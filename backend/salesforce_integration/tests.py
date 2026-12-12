from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlparse

import requests
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from core.models import Organization, OrganizationMembership

from .models import SalesforceConnection, SalesforceRecord
from .services import (
    fetch_records,
    salesforce_request,
    sync_connection,
)
from .tasks import sync_all_salesforce_connections

User = get_user_model()

SF_SETTINGS = dict(
    SALESFORCE_CLIENT_ID="cid",
    SALESFORCE_CLIENT_SECRET="secret",
    SALESFORCE_REDIRECT_URI="http://localhost/api/v1/salesforce/callback/",
    SALESFORCE_LOGIN_URL="https://login.salesforce.com",
    SALESFORCE_API_VERSION="68.0",
    FRONTEND_URL="http://localhost",
)


def fake_response(status_code=200, payload=None):
    response = MagicMock()
    response.status_code = status_code
    response.json.return_value = payload or {}
    response.text = str(payload)
    if status_code >= 400:
        response.raise_for_status.side_effect = requests.HTTPError(response=response)
    else:
        response.raise_for_status.return_value = None
    return response


def opportunity(sf_id, name, modstamp, stage="Prospecting"):
    return {
        "attributes": {"type": "Opportunity"},
        "Id": sf_id,
        "Name": name,
        "StageName": stage,
        "Amount": 1000.0,
        "CloseDate": "2026-12-31",
        "AccountId": None,
        "SystemModstamp": modstamp,
    }


@override_settings(**SF_SETTINGS)
class SalesforceTestBase(TestCase):
    def setUp(self):
        self.org = Organization.objects.create(name="SF Org", slug="sf-org")
        self.admin = User.objects.create_user(
            username="sfadmin", email="sfadmin@test.com", password="x", organization=self.org,
        )
        OrganizationMembership.objects.create(user=self.admin, organization=self.org, role="admin", is_active=True)
        self.member = User.objects.create_user(
            username="sfmember", email="sfmember@test.com", password="x", organization=self.org,
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

    def make_connection(self):
        connection = SalesforceConnection(
            organization=self.org,
            connected_by=self.admin,
            instance_url="https://acme.my.salesforce.com",
        )
        connection.set_tokens("access-1", "refresh-1")
        connection.save()
        return connection

    def callback(self, token_payload, mock_post):
        auth_url = self.client.get(reverse("salesforce-connect")).data["auth_url"]
        state = parse_qs(urlparse(auth_url).query)["state"][0]
        mock_post.return_value = fake_response(payload=token_payload)
        return self.client.get(reverse("salesforce-callback"), {"code": "abc", "state": state})


class SalesforceOAuthTests(SalesforceTestBase):
    def test_connect_requires_org_admin(self):
        self.client.force_authenticate(user=self.member)
        response = self.client.get(reverse("salesforce-connect"))
        self.assertEqual(response.status_code, status.HTTP_403_FORBIDDEN)

    @override_settings(SALESFORCE_CLIENT_ID="")
    def test_connect_not_configured(self):
        response = self.client.get(reverse("salesforce-connect"))
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_connect_returns_pkce_auth_url(self):
        response = self.client.get(reverse("salesforce-connect"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        query = parse_qs(urlparse(response.data["auth_url"]).query)
        self.assertEqual(query["client_id"], ["cid"])
        self.assertEqual(query["scope"], ["api refresh_token"])
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertTrue(query["code_challenge"][0])

    @patch("salesforce_integration.services.requests.post")
    def test_callback_saves_connection(self, mock_post):
        response = self.callback({
            "access_token": "access-1",
            "refresh_token": "refresh-1",
            "instance_url": "https://acme.my.salesforce.com",
            "id": "https://login.salesforce.com/id/00DORG/005USER",
        }, mock_post)

        self.assertEqual(response.status_code, status.HTTP_302_FOUND)
        self.assertIn("salesforce_connected=true", response.url)
        self.assertIn("code_verifier", mock_post.call_args.kwargs["data"])
        self.assertEqual(mock_post.call_args.kwargs["timeout"], (5, 30))
        connection = SalesforceConnection.objects.get(organization=self.org)
        self.assertEqual(connection.instance_url, "https://acme.my.salesforce.com")
        self.assertEqual(connection.salesforce_org_id, "00DORG")
        self.assertEqual(connection.get_refresh_token(), "refresh-1")
        self.assertEqual(connection.connected_by, self.admin)

    def test_callback_invalid_state(self):
        response = self.client.get(reverse("salesforce-callback"), {"code": "abc", "state": "bad"})
        self.assertEqual(response.status_code, status.HTTP_302_FOUND)
        self.assertIn("salesforce_error=invalid_state", response.url)

    def test_status(self):
        self.assertFalse(self.client.get(reverse("salesforce-status")).data["connected"])
        self.make_connection()
        data = self.client.get(reverse("salesforce-status")).data
        self.assertTrue(data["connected"])
        self.assertFalse(data["needs_reconnect"])

    @patch("salesforce_integration.services.requests.post")
    def test_disconnect_revokes_and_deletes(self, mock_post):
        self.make_connection()
        mock_post.return_value = fake_response()
        response = self.client.delete(reverse("salesforce-disconnect"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertFalse(SalesforceConnection.objects.filter(organization=self.org).exists())
        self.assertTrue(mock_post.call_args.args[0].endswith("/services/oauth2/revoke"))

    @patch("salesforce_integration.services.requests.post")
    def test_callback_rejects_user_no_longer_admin(self, mock_post):
        auth_url = self.client.get(reverse("salesforce-connect")).data["auth_url"]
        state = parse_qs(urlparse(auth_url).query)["state"][0]
        OrganizationMembership.objects.filter(user=self.admin).update(role="member")

        response = self.client.get(reverse("salesforce-callback"), {"code": "abc", "state": state})

        self.assertIn("salesforce_error=not_admin", response.url)
        mock_post.assert_not_called()
        self.assertFalse(SalesforceConnection.objects.exists())

    @patch("salesforce_integration.services.requests.post")
    def test_callback_rejects_missing_refresh_token(self, mock_post):
        response = self.callback({"access_token": "a", "instance_url": "https://acme.my.salesforce.com"}, mock_post)
        self.assertIn("salesforce_error=no_refresh_token", response.url)
        self.assertFalse(SalesforceConnection.objects.exists())

    @patch("salesforce_integration.services.requests.post")
    def test_reconnect_revokes_previous_refresh_token(self, mock_post):
        self.make_connection()
        response = self.callback({
            "access_token": "access-2", "refresh_token": "refresh-2",
            "instance_url": "https://acme.my.salesforce.com", "id": "https://login.salesforce.com/id/00DORG/005USER",
        }, mock_post)

        self.assertIn("salesforce_connected=true", response.url)
        revoke = [c for c in mock_post.call_args_list if c.args[0].endswith("/services/oauth2/revoke")]
        self.assertEqual(revoke[0].kwargs["data"], {"token": "refresh-1"})
        self.assertEqual(SalesforceConnection.objects.get().get_refresh_token(), "refresh-2")

    @patch("salesforce_integration.services.requests.post")
    def test_disconnect_reports_failed_revoke(self, mock_post):
        self.make_connection()
        mock_post.return_value = fake_response(503)
        response = self.client.delete(reverse("salesforce-disconnect"))
        self.assertFalse(response.data["revoked"])
        self.assertFalse(SalesforceConnection.objects.exists())


class SalesforceTokenRefreshTests(SalesforceTestBase):
    @patch("salesforce_integration.services.requests.post")
    @patch("salesforce_integration.services.requests.request")
    def test_401_refreshes_and_saves_rotated_refresh_token(self, mock_request, mock_post):
        connection = self.make_connection()
        mock_request.side_effect = [fake_response(401), fake_response(payload={"ok": True})]
        mock_post.return_value = fake_response(payload={"access_token": "access-2", "refresh_token": "refresh-2"})

        response = salesforce_request(connection, "GET", "/services/data/v68.0/limits/")

        self.assertEqual(response.json(), {"ok": True})
        self.assertEqual(mock_post.call_args.kwargs["data"]["refresh_token"], "refresh-1")
        self.assertEqual(mock_request.call_args.kwargs["headers"]["Authorization"], "Bearer access-2")
        connection.refresh_from_db()
        self.assertEqual(connection.get_access_token(), "access-2")
        self.assertEqual(connection.get_refresh_token(), "refresh-2")

    @patch("salesforce_integration.services.requests.post")
    @patch("salesforce_integration.services.requests.request")
    def test_invalid_grant_marks_reconnect(self, mock_request, mock_post):
        connection = self.make_connection()
        mock_request.return_value = fake_response(401)
        mock_post.return_value = fake_response(400, {"error": "invalid_grant"})

        response = self.client.post(reverse("salesforce-fetch"))

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        connection.refresh_from_db()
        self.assertTrue(connection.needs_reconnect)
        self.assertIn("invalid_grant", connection.last_error)

    @patch("salesforce_integration.services.requests.post")
    @patch("salesforce_integration.services.requests.request")
    def test_refresh_error_other_than_invalid_grant_keeps_connection(self, mock_request, mock_post):
        connection = self.make_connection()
        mock_request.return_value = fake_response(401)
        mock_post.return_value = fake_response(400, {"error": "invalid_client"})

        response = self.client.post(reverse("salesforce-fetch"))

        self.assertEqual(response.status_code, status.HTTP_502_BAD_GATEWAY)
        connection.refresh_from_db()
        self.assertFalse(connection.needs_reconnect)

    @patch("salesforce_integration.services.requests.request")
    def test_unreadable_token_marks_reconnect(self, mock_request):
        connection = self.make_connection()
        SalesforceConnection.objects.filter(pk=connection.pk).update(encrypted_access_token="not-a-token")

        response = self.client.post(reverse("salesforce-fetch"))

        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)
        mock_request.assert_not_called()
        connection.refresh_from_db()
        self.assertTrue(connection.needs_reconnect)


class SalesforceSyncTests(SalesforceTestBase):
    @patch("salesforce_integration.services.requests.request")
    def test_fetch_records_follows_pages_and_upserts(self, mock_request):
        connection = self.make_connection()
        mock_request.side_effect = [
            fake_response(payload={
                "records": [opportunity("006A", "Deal A", "2026-12-01T10:00:00.000+0000")],
                "nextRecordsUrl": "/services/data/v68.0/query/01g-2000",
            }),
            fake_response(payload={"records": [opportunity("006B", "Deal B", "2026-12-02T10:00:00.000+0000")]}),
            fake_response(payload={"records": [opportunity("006A", "Deal A renamed", "2026-12-03T10:00:00.000+0000")]}),
        ]

        latest = fetch_records(connection, "Opportunity")
        self.assertEqual(latest, "2026-12-02T10:00:00.000+0000")
        self.assertEqual(mock_request.call_args_list[1].args[1], "https://acme.my.salesforce.com/services/data/v68.0/query/01g-2000")

        fetch_records(connection, "Opportunity", since=latest)
        soql = mock_request.call_args.kwargs["params"]["q"]
        self.assertIn("WHERE SystemModstamp >= 2026-12-02T10:00:00Z", soql)
        self.assertEqual(SalesforceRecord.objects.filter(connection=connection).count(), 2)
        record = SalesforceRecord.objects.get(salesforce_id="006A")
        self.assertEqual(record.name, "Deal A renamed")
        self.assertNotIn("attributes", record.data)

    @patch("salesforce_integration.services.requests.request")
    def test_sync_connection_removes_deleted_and_saves_cursors(self, mock_request):
        connection = self.make_connection()
        SalesforceRecord.objects.create(connection=connection, object_type="Account", salesforce_id="001GONE")

        def respond(method, url, **kwargs):
            if url.endswith("/sobjects/Account/deleted/"):
                return fake_response(payload={
                    "deletedRecords": [{"id": "001GONE", "deletedDate": "2026-12-03T00:00:00.000+0000"}],
                    "latestDateCovered": "2026-12-04T00:00:00.000+0000",
                })
            if url.endswith("/deleted/"):
                return fake_response(payload={"deletedRecords": [], "latestDateCovered": "2026-12-04T00:00:00.000+0000"})
            return fake_response(payload={"records": []})

        mock_request.side_effect = respond
        SalesforceConnection.objects.filter(pk=connection.pk).update(
            created_at=connection.created_at.replace(year=2025)
        )
        connection.refresh_from_db()

        sync_connection(connection)

        self.assertFalse(SalesforceRecord.objects.filter(salesforce_id="001GONE").exists())
        connection.refresh_from_db()
        self.assertEqual(connection.sync_cursors["Account_deleted"], "2026-12-04T00:00:00.000+0000")
        self.assertIsNotNone(connection.last_sync_at)

    @patch("salesforce_integration.tasks.sync_connection")
    def test_beat_task_records_errors(self, mock_sync):
        connection = self.make_connection()
        mock_sync.side_effect = RuntimeError("boom")
        sync_all_salesforce_connections.apply()
        connection.refresh_from_db()
        self.assertEqual(connection.last_error, "boom")

    @patch("salesforce_integration.services.requests.request")
    def test_fetch_view_returns_counts(self, mock_request):
        connection = self.make_connection()
        SalesforceRecord.objects.create(connection=connection, object_type="Opportunity", salesforce_id="006GONE")
        mock_request.side_effect = [
            fake_response(payload={"records": []}),
            fake_response(payload={"records": []}),
            fake_response(payload={"records": [opportunity("006A", "Deal A", "2026-12-01T10:00:00.000+0000")]}),
        ]
        self.client.force_authenticate(user=self.member)
        response = self.client.post(reverse("salesforce-fetch"))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(response.data["counts"], {"Account": 0, "Contact": 0, "Opportunity": 1})

        records = self.client.get(reverse("salesforce-records"), {"object_type": "Opportunity"}).data
        self.assertEqual(records["count"], 1)
        self.assertEqual(records["results"][0]["name"], "Deal A")
        self.assertFalse(connection.records.filter(salesforce_id="006GONE").exists())

    def test_records_rejects_unknown_object_type(self):
        self.make_connection()
        response = self.client.get(reverse("salesforce-records"), {"object_type": "Lead"})
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)

    def test_records_with_same_name_are_ordered_by_id(self):
        connection = self.make_connection()
        ids = [
            SalesforceRecord.objects.create(connection=connection, object_type="Account", salesforce_id=f"001{i}", name="Same").id
            for i in range(3)
        ]
        results = self.client.get(reverse("salesforce-records"), {"object_type": "Account"}).data["results"]
        self.assertEqual([r["id"] for r in results], ids)

    @patch("salesforce_integration.tasks.sync_connection")
    def test_beat_skips_connection_already_syncing(self, mock_sync):
        connection = self.make_connection()
        lock = f"salesforce-sync:{connection.pk}"
        cache.set(lock, 1, 60)
        try:
            sync_all_salesforce_connections.apply()
        finally:
            cache.delete(lock)
        mock_sync.assert_not_called()


class SalesforceOpportunityUpdateTests(SalesforceTestBase):
    @patch("salesforce_integration.services.requests.request")
    def test_patch_pushes_to_salesforce(self, mock_request):
        connection = self.make_connection()
        record = SalesforceRecord.objects.create(
            connection=connection,
            object_type="Opportunity",
            salesforce_id="006A",
            name="Deal A",
            data={"Id": "006A", "Name": "Deal A", "StageName": "Prospecting"},
        )
        mock_request.return_value = fake_response(204)

        response = self.client.patch(
            reverse("salesforce-record-update", args=[record.pk]),
            {"StageName": "Closed Won", "CloseDate": "2027-01-15", "Amount": 2500},
            format="json",
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        method, url = mock_request.call_args.args
        self.assertEqual(method, "PATCH")
        self.assertTrue(url.endswith("/services/data/v68.0/sobjects/Opportunity/006A"))
        self.assertEqual(
            mock_request.call_args.kwargs["json"],
            {"StageName": "Closed Won", "CloseDate": "2027-01-15", "Amount": 2500.0},
        )
        record.refresh_from_db()
        self.assertEqual(record.data["StageName"], "Closed Won")

    def test_patch_rejects_non_opportunity(self):
        connection = self.make_connection()
        record = SalesforceRecord.objects.create(connection=connection, object_type="Account", salesforce_id="001A")
        response = self.client.patch(
            reverse("salesforce-record-update", args=[record.pk]), {"Name": "x"}, format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)

    @patch("salesforce_integration.services.requests.request")
    def test_patch_salesforce_error_returns_502(self, mock_request):
        connection = self.make_connection()
        record = SalesforceRecord.objects.create(connection=connection, object_type="Opportunity", salesforce_id="006A")
        mock_request.return_value = fake_response(400, [{"errorCode": "FIELD_CUSTOM_VALIDATION_EXCEPTION"}])
        response = self.client.patch(
            reverse("salesforce-record-update", args=[record.pk]), {"StageName": "Bad"}, format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_502_BAD_GATEWAY)

    @patch("salesforce_integration.services.requests.request")
    def test_patch_rejects_amount_over_16_digits(self, mock_request):
        connection = self.make_connection()
        record = SalesforceRecord.objects.create(connection=connection, object_type="Opportunity", salesforce_id="006A")
        response = self.client.patch(
            reverse("salesforce-record-update", args=[record.pk]), {"Amount": "1000000000000000000"}, format="json",
        )
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Amount", response.data)
        mock_request.assert_not_called()


@patch("salesforce_integration.services.time.sleep")
@patch("salesforce_integration.services.requests.request")
class SalesforceResilienceTests(SalesforceTestBase):
    def test_retries_transient_errors_then_succeeds(self, mock_request, mock_sleep):
        connection = self.make_connection()
        mock_request.side_effect = [
            fake_response(503),
            requests.exceptions.ChunkedEncodingError("dropped"),
            fake_response(payload={"ok": True}),
        ]

        response = salesforce_request(connection, "GET", "/services/data/v68.0/limits/")

        self.assertEqual(response.json(), {"ok": True})
        self.assertEqual(mock_request.call_count, 3)
        self.assertEqual([c.args[0] for c in mock_sleep.call_args_list], [1, 2])
        self.assertEqual(mock_request.call_args.kwargs["timeout"], (5, 30))

    def test_gives_up_after_max_retries(self, mock_request, mock_sleep):
        self.make_connection()
        mock_request.return_value = fake_response(503)

        response = self.client.post(reverse("salesforce-fetch"))

        self.assertEqual(response.status_code, status.HTTP_502_BAD_GATEWAY)
        self.assertEqual(mock_request.call_count, 3)

    def test_read_timeout_returns_504_without_retry(self, mock_request, mock_sleep):
        self.make_connection()
        mock_request.side_effect = requests.ReadTimeout("slow")

        response = self.client.post(reverse("salesforce-fetch"))

        self.assertEqual(response.status_code, status.HTTP_504_GATEWAY_TIMEOUT)
        self.assertEqual(response.data["error"], "timeout")
        self.assertEqual(mock_request.call_count, 1)

    def test_api_limit_returns_429_without_retry(self, mock_request, mock_sleep):
        self.make_connection()
        mock_request.return_value = fake_response(403, [{"errorCode": "REQUEST_LIMIT_EXCEEDED"}])

        response = self.client.post(reverse("salesforce-fetch"))

        self.assertEqual(response.status_code, status.HTTP_429_TOO_MANY_REQUESTS)
        self.assertEqual(response.data["error"], "rate_limited")
        self.assertEqual(mock_request.call_count, 1)
