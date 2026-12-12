import logging

import requests
from django.conf import settings
from django.contrib.auth import get_user_model
from django.shortcuts import get_object_or_404, redirect
from rest_framework import generics, serializers, status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from core.admin_permissions import IsOrgAdmin
from core.admin_utils import is_org_admin
from core.models import Organization
from core.services.oauth_state import OAuthStateExpired, OAuthStateInvalid, create_oauth_state, validate_oauth_state

from .models import SalesforceConnection, SalesforceRecord
from .serializers import OpportunityUpdateSerializer, SalesforceRecordSerializer
from .services import (
    SALESFORCE_OAUTH_STATE_FLOW,
    SALESFORCE_OAUTH_STATE_MAX_AGE_SECONDS,
    SalesforceRateLimited,
    SalesforceReconnectRequired,
    build_authorization_url,
    exchange_code_for_token,
    fetch_all_records,
    revoke_connection,
    save_connection,
    update_opportunity,
)

logger = logging.getLogger(__name__)


def _organization(user):
    return getattr(user, "current_organization", None) or getattr(user, "organization", None)


def _connection_for(user):
    return SalesforceConnection.objects.filter(organization=_organization(user)).first()


class SalesforceThrottle(UserRateThrottle):
    scope = "salesforce"
    rate = "30/minute"


def _salesforce_error_response(exc):
    if isinstance(exc, SalesforceReconnectRequired):
        return Response({"error": "reconnect_required"}, status=status.HTTP_409_CONFLICT)
    logger.warning("salesforce api call failed: %s", exc)
    if isinstance(exc, SalesforceRateLimited):
        return Response({"error": "rate_limited"}, status=status.HTTP_429_TOO_MANY_REQUESTS)
    if isinstance(exc, requests.Timeout):
        return Response({"error": "timeout"}, status=status.HTTP_504_GATEWAY_TIMEOUT)
    return Response({"error": "salesforce_request_failed"}, status=status.HTTP_502_BAD_GATEWAY)


class SalesforceConnectView(APIView):
    permission_classes = [IsAuthenticated, IsOrgAdmin]

    def get(self, request):
        if not settings.SALESFORCE_CLIENT_ID or not settings.SALESFORCE_REDIRECT_URI:
            return Response({"error": "salesforce_not_configured"}, status=status.HTTP_400_BAD_REQUEST)
        state = create_oauth_state(
            flow=SALESFORCE_OAUTH_STATE_FLOW,
            payload={"user_id": request.user.id, "organization_id": _organization(request.user).id},
            ttl_seconds=SALESFORCE_OAUTH_STATE_MAX_AGE_SECONDS,
        )
        return Response({"auth_url": build_authorization_url(state)})


class SalesforceCallbackView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        page = f"{settings.FRONTEND_URL}/integrations/salesforce"
        state = request.query_params.get("state")
        code = request.query_params.get("code")
        try:
            payload = validate_oauth_state(
                state,
                expected_flow=SALESFORCE_OAUTH_STATE_FLOW,
                ttl_seconds=SALESFORCE_OAUTH_STATE_MAX_AGE_SECONDS,
            )
        except OAuthStateExpired:
            return redirect(f"{page}?salesforce_error=state_expired")
        except OAuthStateInvalid:
            return redirect(f"{page}?salesforce_error=invalid_state")

        if not code:
            return redirect(f"{page}?salesforce_error=access_denied")

        organization = Organization.objects.filter(id=payload.get("organization_id")).first()
        if organization is None:
            return redirect(f"{page}?salesforce_error=invalid_state")
        user = get_user_model().objects.filter(id=payload.get("user_id"), is_active=True).first()
        if user is None or _organization(user) != organization or not is_org_admin(user):
            return redirect(f"{page}?salesforce_error=not_admin")

        try:
            token_data = exchange_code_for_token(code, state)
            if not token_data.get("refresh_token"):
                return redirect(f"{page}?salesforce_error=no_refresh_token")
            save_connection(organization, user, token_data)
        except Exception:
            logger.exception("salesforce token exchange failed org=%s", organization.id)
            return redirect(f"{page}?salesforce_error=token_exchange_failed")

        return redirect(f"{page}?salesforce_connected=true")


class SalesforceStatusView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        connection = _connection_for(request.user)
        if connection is None:
            return Response({"connected": False})
        return Response({
            "connected": True,
            "needs_reconnect": connection.needs_reconnect,
            "instance_url": connection.instance_url,
            "last_sync_at": connection.last_sync_at,
            "last_error": connection.last_error,
        })


class SalesforceDisconnectView(APIView):
    permission_classes = [IsAuthenticated, IsOrgAdmin]

    def delete(self, request):
        connection = _connection_for(request.user)
        revoked = revoke_connection(connection) if connection is not None else True
        return Response({"message": "Disconnected from Salesforce", "revoked": revoked})


class SalesforceFetchView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [SalesforceThrottle]

    def post(self, request):
        connection = _connection_for(request.user)
        if connection is None:
            return Response({"error": "not_connected"}, status=status.HTTP_404_NOT_FOUND)
        try:
            counts = fetch_all_records(connection)
        except (SalesforceReconnectRequired, SalesforceRateLimited, requests.RequestException) as exc:
            return _salesforce_error_response(exc)
        return Response({"counts": counts})


class SalesforceRecordListView(generics.ListAPIView):
    permission_classes = [IsAuthenticated]
    serializer_class = SalesforceRecordSerializer

    def get_queryset(self):
        qs = SalesforceRecord.objects.filter(connection__organization=_organization(self.request.user))
        object_type = self.request.query_params.get("object_type")
        if object_type:
            if object_type not in SalesforceRecord.ObjectType.values:
                raise serializers.ValidationError({"object_type": "Must be Account, Contact or Opportunity."})
            qs = qs.filter(object_type=object_type)
        return qs.order_by("object_type", "name", "id")


class SalesforceOpportunityUpdateView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [SalesforceThrottle]

    def patch(self, request, pk):
        record = get_object_or_404(
            SalesforceRecord.objects.select_related("connection"),
            pk=pk,
            object_type=SalesforceRecord.ObjectType.OPPORTUNITY,
            connection__organization=_organization(request.user),
        )
        serializer = OpportunityUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            record = update_opportunity(record, serializer.validated_data)
        except (SalesforceReconnectRequired, SalesforceRateLimited, requests.RequestException) as exc:
            return _salesforce_error_response(exc)
        return Response(SalesforceRecordSerializer(record).data)
