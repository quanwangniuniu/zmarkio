import logging

from celery import shared_task

from .models import SalesforceConnection
from .services import SalesforceReconnectRequired, sync_connection

logger = logging.getLogger(__name__)


@shared_task(bind=True, ignore_result=True)
def sync_all_salesforce_connections(self):
    qs = SalesforceConnection.objects.filter(is_active=True, needs_reconnect=False)
    for connection in qs.iterator():
        try:
            sync_connection(connection)
        except SalesforceReconnectRequired:
            logger.warning("salesforce sync needs reconnect org=%s", connection.organization_id)
        except Exception as exc:
            logger.exception("salesforce beat sync failed org=%s", connection.organization_id)
            SalesforceConnection.objects.filter(pk=connection.pk).update(last_error=str(exc)[:500])
