import logging

from django.conf import settings
from django.db import models

from core.crypto import DecryptionError, decrypt_token, encrypt_token
from core.models import Organization, TimeStampedModel

logger = logging.getLogger(__name__)


class SalesforceConnection(TimeStampedModel):
    organization = models.OneToOneField(
        Organization,
        on_delete=models.CASCADE,
        related_name="salesforce_connection",
    )
    connected_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="salesforce_connections",
    )
    instance_url = models.URLField(max_length=255)
    salesforce_org_id = models.CharField(max_length=64, blank=True, default="")
    encrypted_access_token = models.TextField()
    encrypted_refresh_token = models.TextField()
    is_active = models.BooleanField(default=True)
    needs_reconnect = models.BooleanField(default=False)
    last_error = models.TextField(blank=True, default="")
    sync_cursors = models.JSONField(default=dict, blank=True)
    last_sync_at = models.DateTimeField(null=True, blank=True)

    def set_tokens(self, access_token: str | None, refresh_token: str | None) -> None:
        self.encrypted_access_token = encrypt_token(access_token) or ""
        self.encrypted_refresh_token = encrypt_token(refresh_token) or ""

    def get_access_token(self) -> str | None:
        try:
            return decrypt_token(self.encrypted_access_token)
        except DecryptionError:
            logger.error(
                "SalesforceConnection(org=%s): access token decryption failed — reconnect required.",
                self.organization_id,
            )
            return None

    def get_refresh_token(self) -> str | None:
        try:
            return decrypt_token(self.encrypted_refresh_token)
        except DecryptionError:
            logger.error(
                "SalesforceConnection(org=%s): refresh token decryption failed — reconnect required.",
                self.organization_id,
            )
            return None

    def __str__(self):
        return f"SalesforceConnection(org={self.organization_id}, active={self.is_active})"


class SalesforceRecord(TimeStampedModel):
    class ObjectType(models.TextChoices):
        ACCOUNT = "Account", "Account"
        CONTACT = "Contact", "Contact"
        OPPORTUNITY = "Opportunity", "Opportunity"

    connection = models.ForeignKey(
        SalesforceConnection,
        on_delete=models.CASCADE,
        related_name="records",
    )
    object_type = models.CharField(max_length=32, choices=ObjectType.choices)
    salesforce_id = models.CharField(max_length=18)
    name = models.CharField(max_length=255, blank=True, default="")
    data = models.JSONField(default=dict, blank=True)
    system_modstamp = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["object_type", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["connection", "salesforce_id"],
                name="uniq_salesforce_record_per_connection",
            ),
        ]
        indexes = [models.Index(fields=["connection", "object_type"])]

    def __str__(self):
        return f"SalesforceRecord({self.object_type} {self.salesforce_id})"
