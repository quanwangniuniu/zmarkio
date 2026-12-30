import pytest
from django.urls import reverse
from rest_framework import status

from org_customization.models import OptionConfig
from org_customization.services import NOTIFICATION_SURFACES

pytestmark = pytest.mark.django_db


def _url(name, project):
    return f"{reverse(name)}?project_id={project.id}"


def test_get_returns_notifications_defaults(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.get(_url('org-customization-notifications-config', project))

    assert response.status_code == status.HTTP_200_OK
    options = response.data['options']
    for field, items in NOTIFICATION_SURFACES.items():
        assert [o['value'] for o in options if o['field'] == field] == [key for key, _ in items]
    assert all(o['enabled'] for o in options)
    assert [o['value'] for o in options if o['is_default']] == ['all']


def test_system_config_saves_notifications(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.put(_url('org-customization-system-config', project), {'notifications': {'options': [
        {'field': 'tab', 'value': 'csm', 'enabled': False},
        {'field': 'tab', 'value': 'mentions', 'label': 'Tagged', 'order': 0},
        {'field': 'panel', 'value': 'drawer', 'enabled': False, 'label': 'Ignored', 'order': 5},
    ]}}, format='json')

    assert response.status_code == status.HTTP_200_OK, response.data
    rows = {(r.field, r.value): r for r in OptionConfig.objects.filter(module='notifications')}
    assert rows[('tab', 'csm')].enabled is False
    assert (rows[('tab', 'mentions')].label, rows[('tab', 'mentions')].order) == ('Tagged', 0)
    drawer = rows[('panel', 'drawer')]
    assert (drawer.enabled, drawer.label, drawer.order) == (False, None, 0)


@pytest.mark.parametrize('item', [
    {'field': 'tab', 'value': 'all', 'enabled': False},
    {'field': 'tab', 'value': 'archived'},
    {'field': 'panel', 'value': 'bell'},
])
def test_system_config_rejects_invalid_notifications(api_client, user, project, item):
    api_client.force_authenticate(user=user)

    response = api_client.put(
        _url('org-customization-system-config', project), {'notifications': {'options': [item]}}, format='json'
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert not OptionConfig.objects.exists()
