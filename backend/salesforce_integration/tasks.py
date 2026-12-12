import logging

from celery import shared_task
from django.core.cache import cache

from .models import SalesforceConnection
from .services import SalesforceReconnectRequired, sync_connection

logger = logging.getLogger(__name__)

SYNC_LOCK_SECONDS = 30 * 60


@shared_task(bind=True, ignore_result=True)
def sync_all_salesforce_connections(self):
    qs = SalesforceConnection.objects.filter(needs_reconnect=False)
    for connection in qs.iterator():
        lock = f"salesforce-sync:{connection.pk}"
        if not cache.add(lock, 1, timeout=SYNC_LOCK_SECONDS):
            logger.info("salesforce sync already running org=%s", connection.organization_id)
            continue
        try:
            sync_connection(connection)
        except SalesforceReconnectRequired:
            logger.warning("salesforce sync needs reconnect org=%s", connection.organization_id)
        except Exception as exc:
            logger.exception("salesforce beat sync failed org=%s", connection.organization_id)
            SalesforceConnection.objects.filter(pk=connection.pk).update(last_error=str(exc)[:500])
        finally:
            cache.delete(lock)
