import pytest
from django.urls import reverse
from rest_framework import status

from calendars.models import CalendarSettings
from org_customization.models import OptionConfig

pytestmark = pytest.mark.django_db


def _url(name, project):
    return f"{reverse(name)}?project_id={project.id}"


def test_get_returns_calendar_defaults(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.get(_url('org-customization-calendar-config', project))

    assert response.status_code == status.HTTP_200_OK
    options = response.data['options']
    views = [value for value, _ in CalendarSettings._meta.get_field('default_view').choices]
    assert [o['value'] for o in options if o['field'] == 'tab'] == views
    assert [o['value'] for o in options if o['field'] == 'scope'] == ['team', 'personal']
    assert [o['value'] for o in options if o['field'] == 'toolbar'] == ['booking_links']
    assert all(o['enabled'] for o in options)
    assert [(o['field'], o['value']) for o in options if o['is_default']] == [('tab', 'week'), ('scope', 'personal')]


def test_system_config_saves_calendar(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.put(_url('org-customization-system-config', project), {'calendar': {'options': [
        {'field': 'tab', 'value': 'year', 'enabled': False},
        {'field': 'tab', 'value': 'agenda', 'label': 'List', 'order': 0},
        {'field': 'scope', 'value': 'team', 'enabled': False, 'label': 'ignored'},
        {'field': 'toolbar', 'value': 'booking_links', 'enabled': False},
    ]}}, format='json')

    assert response.status_code == status.HTTP_200_OK, response.data
    rows = {(r.field, r.value): r for r in OptionConfig.objects.filter(module='calendar')}
    assert rows[('tab', 'year')].enabled is False
    assert (rows[('tab', 'agenda')].label, rows[('tab', 'agenda')].order) == ('List', 0)
    assert (rows[('scope', 'team')].enabled, rows[('scope', 'team')].label) == (False, None)
    assert rows[('toolbar', 'booking_links')].enabled is False


@pytest.mark.parametrize('item', [
    {'field': 'tab', 'value': 'week', 'enabled': False},
    {'field': 'tab', 'value': 'quarter'},
    {'field': 'scope', 'value': 'personal', 'enabled': False},
    {'field': 'toolbar', 'value': 'print'},
])
def test_system_config_rejects_invalid_calendar(api_client, user, project, item):
    api_client.force_authenticate(user=user)

    response = api_client.put(_url('org-customization-system-config', project), {'calendar': {'options': [item]}}, format='json')

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert not OptionConfig.objects.exists()
