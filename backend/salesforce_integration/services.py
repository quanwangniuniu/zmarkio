from __future__ import annotations

import base64
import hashlib
import logging
import secrets
import time
from datetime import timedelta, timezone as dt_timezone
from urllib.parse import urlencode

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from .models import SalesforceConnection, SalesforceRecord

logger = logging.getLogger(__name__)

SALESFORCE_OAUTH_STATE_FLOW = "salesforce-oauth-state"
SALESFORCE_OAUTH_STATE_MAX_AGE_SECONDS = 600
SALESFORCE_SCOPES = "api refresh_token"
DELETED_LOOKBACK_DAYS = 14
REQUEST_TIMEOUT = (5, 30)
MAX_RETRIES = 2
RETRY_STATUS_CODES = (500, 502, 503, 504)

OBJECT_FIELDS = {
    SalesforceRecord.ObjectType.ACCOUNT: ["Id", "Name", "Type", "Industry", "Phone", "Website", "SystemModstamp"],
    SalesforceRecord.ObjectType.CONTACT: ["Id", "Name", "Email", "Phone", "Title", "AccountId", "SystemModstamp"],
    SalesforceRecord.ObjectType.OPPORTUNITY: [
        "Id", "Name", "StageName", "Amount", "CloseDate", "AccountId", "SystemModstamp",
    ],
}


class SalesforceReconnectRequired(Exception):
    pass


class SalesforceRateLimited(Exception):
    pass


def _login_url() -> str:
    return settings.SALESFORCE_LOGIN_URL.rstrip("/")


def _api_path(path: str) -> str:
    return f"/services/data/v{settings.SALESFORCE_API_VERSION}{path}"


def _pkce_cache_key(state: str) -> str:
    return f"salesforce-pkce:{hashlib.sha256(state.encode()).hexdigest()}"


def build_authorization_url(state: str) -> str:
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    cache.set(_pkce_cache_key(state), verifier, timeout=SALESFORCE_OAUTH_STATE_MAX_AGE_SECONDS)
    params = {
        "response_type": "code",
        "client_id": settings.SALESFORCE_CLIENT_ID,
        "redirect_uri": settings.SALESFORCE_REDIRECT_URI,
        "scope": SALESFORCE_SCOPES,
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    return f"{_login_url()}/services/oauth2/authorize?{urlencode(params)}"


def exchange_code_for_token(code: str, state: str) -> dict:
    verifier = cache.get(_pkce_cache_key(state))
    cache.delete(_pkce_cache_key(state))
    if not verifier:
        raise ValueError("PKCE verifier expired")
    response = requests.post(
        f"{_login_url()}/services/oauth2/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "client_id": settings.SALESFORCE_CLIENT_ID,
            "client_secret": settings.SALESFORCE_CLIENT_SECRET,
            "redirect_uri": settings.SALESFORCE_REDIRECT_URI,
            "code_verifier": verifier,
        },
        timeout=REQUEST_TIMEOUT,
    )
    response.raise_for_status()
    return response.json()


def save_connection(organization, user, token_data: dict) -> SalesforceConnection:
    previous = SalesforceConnection.objects.filter(organization=organization).first()
    if previous is not None and previous.get_refresh_token() != token_data.get("refresh_token"):
        revoke_connection(previous)
    identity = token_data.get("id", "").rstrip("/").split("/")
    with transaction.atomic():
        SalesforceConnection.objects.filter(organization=organization).delete()
        connection = SalesforceConnection(
            organization=organization,
            connected_by=user,
            instance_url=token_data["instance_url"],
            salesforce_org_id=identity[-2] if len(identity) >= 2 else "",
        )
        connection.set_tokens(token_data["access_token"], token_data.get("refresh_token"))
        connection.save()
    return connection


def revoke_connection(connection: SalesforceConnection) -> bool:
    token = connection.get_refresh_token()
    revoked = not token
    if token:
        try:
            response = requests.post(
                f"{_login_url()}/services/oauth2/revoke", data={"token": token}, timeout=REQUEST_TIMEOUT,
            )
            revoked = response.status_code in (200, 400)
            if not revoked:
                logger.warning("salesforce revoke failed org=%s status=%s", connection.organization_id, response.status_code)
        except requests.RequestException:
            logger.warning("salesforce revoke failed org=%s", connection.organization_id, exc_info=True)
    connection.delete()
    return revoked


def _mark_reconnect(connection: SalesforceConnection, error: str) -> None:
    SalesforceConnection.objects.filter(pk=connection.pk).update(needs_reconnect=True, last_error=error)
    connection.needs_reconnect = True
    connection.last_error = error
    raise SalesforceReconnectRequired(error)


def refresh_access_token(connection: SalesforceConnection) -> None:
    reconnect_error = None
    with transaction.atomic():
        locked = SalesforceConnection.objects.select_for_update().get(pk=connection.pk)
        refresh_token = locked.get_refresh_token()
        if not refresh_token:
            reconnect_error = "Stored Salesforce refresh token could not be read."
        elif locked.encrypted_access_token == connection.encrypted_access_token:
            response = requests.post(
                f"{_login_url()}/services/oauth2/token",
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                    "client_id": settings.SALESFORCE_CLIENT_ID,
                    "client_secret": settings.SALESFORCE_CLIENT_SECRET,
                },
                timeout=REQUEST_TIMEOUT,
            )
            if response.status_code in (400, 401) and "invalid_grant" in response.text:
                reconnect_error = response.text[:500]
            else:
                response.raise_for_status()
                data = response.json()
                locked.set_tokens(data["access_token"], data.get("refresh_token") or locked.get_refresh_token())
                locked.save(update_fields=["encrypted_access_token", "encrypted_refresh_token", "updated_at"])
    if reconnect_error is not None:
        _mark_reconnect(connection, reconnect_error)
    connection.refresh_from_db()


def salesforce_request(connection: SalesforceConnection, method: str, path: str, **kwargs) -> requests.Response:
    if connection.needs_reconnect:
        raise SalesforceReconnectRequired(connection.last_error)

    def send():
        token = connection.get_access_token()
        if not token:
            _mark_reconnect(connection, "Stored Salesforce access token could not be read.")
        for attempt in range(MAX_RETRIES + 1):
            try:
                response = requests.request(
                    method,
                    f"{connection.instance_url}{path}",
                    headers={"Authorization": f"Bearer {token}"},
                    timeout=REQUEST_TIMEOUT,
                    **kwargs,
                )
            except (requests.ConnectionError, requests.exceptions.ChunkedEncodingError):
                if attempt == MAX_RETRIES:
                    raise
            else:
                if response.status_code not in RETRY_STATUS_CODES or attempt == MAX_RETRIES:
                    return response
            logger.warning("salesforce retry %s %s attempt=%s", method, path, attempt + 1)
            time.sleep(2 ** attempt)

    response = send()
    if response.status_code == 401:
        refresh_access_token(connection)
        response = send()
    if response.status_code == 403 and "REQUEST_LIMIT_EXCEEDED" in response.text:
        raise SalesforceRateLimited(response.text[:500])
    response.raise_for_status()
    return response


def _soql_datetime(value: str) -> str:
    return parse_datetime(value).astimezone(dt_timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fetch_records(connection: SalesforceConnection, object_type: str, since: str | None = None) -> str | None:
    soql = f"SELECT {', '.join(OBJECT_FIELDS[object_type])} FROM {object_type}"
    if since:
        soql += f" WHERE SystemModstamp >= {_soql_datetime(since)}"
    soql += " ORDER BY SystemModstamp"

    latest = since
    response = salesforce_request(connection, "GET", _api_path("/query/"), params={"q": soql})
    while True:
        payload = response.json()
        rows = []
        for item in payload.get("records", []):
            item.pop("attributes", None)
            rows.append(SalesforceRecord(
                connection=connection,
                object_type=object_type,
                salesforce_id=item["Id"],
                name=(item.get("Name") or "")[:255],
                data=item,
                system_modstamp=parse_datetime(item["SystemModstamp"]) if item.get("SystemModstamp") else None,
            ))
            latest = item.get("SystemModstamp") or latest
        SalesforceRecord.objects.bulk_create(
            rows,
            update_conflicts=True,
            unique_fields=["connection", "salesforce_id"],
            update_fields=["object_type", "name", "data", "system_modstamp", "updated_at"],
        )
        next_url = payload.get("nextRecordsUrl")
        if not next_url:
            return latest
        response = salesforce_request(connection, "GET", next_url)


def remove_deleted_records(connection: SalesforceConnection, object_type: str, since: str | None) -> str | None:
    now = timezone.now()
    start = max(
        parse_datetime(since) if since else connection.created_at,
        now - timedelta(days=DELETED_LOOKBACK_DAYS),
    )
    if now - start < timedelta(minutes=2):
        return since
    response = salesforce_request(
        connection,
        "GET",
        _api_path(f"/sobjects/{object_type}/deleted/"),
        params={"start": start.isoformat(timespec="seconds"), "end": now.isoformat(timespec="seconds")},
    )
    payload = response.json()
    deleted_ids = [row["id"] for row in payload.get("deletedRecords", [])]
    SalesforceRecord.objects.filter(connection=connection, salesforce_id__in=deleted_ids).delete()
    return payload.get("latestDateCovered") or since


def fetch_all_records(connection: SalesforceConnection) -> dict:
    started = timezone.now()
    for object_type in OBJECT_FIELDS:
        fetch_records(connection, object_type)
    connection.records.filter(updated_at__lt=started).delete()
    return {
        object_type: connection.records.filter(object_type=object_type).count()
        for object_type in OBJECT_FIELDS
    }


def sync_connection(connection: SalesforceConnection) -> None:
    cursors = dict(connection.sync_cursors or {})
    for object_type in OBJECT_FIELDS:
        cursors[object_type] = fetch_records(connection, object_type, since=cursors.get(object_type))
        deleted_key = f"{object_type}_deleted"
        cursors[deleted_key] = remove_deleted_records(connection, object_type, cursors.get(deleted_key))
    connection.sync_cursors = cursors
    connection.last_sync_at = timezone.now()
    connection.last_error = ""
    connection.save(update_fields=["sync_cursors", "last_sync_at", "last_error", "updated_at"])


def update_opportunity(record: SalesforceRecord, changes: dict) -> SalesforceRecord:
    salesforce_request(
        record.connection,
        "PATCH",
        _api_path(f"/sobjects/Opportunity/{record.salesforce_id}"),
        json=changes,
    )
    record.data = {**record.data, **changes}
    if "Name" in changes:
        record.name = changes["Name"][:255]
    record.save(update_fields=["data", "name", "updated_at"])
    return record
