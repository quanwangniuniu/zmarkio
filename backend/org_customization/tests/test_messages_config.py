import pytest
from django.urls import reverse
from rest_framework import status

from org_customization.models import OptionConfig
from org_customization.services import MESSAGES_SURFACES

pytestmark = pytest.mark.django_db


def _url(name, project):
    return f"{reverse(name)}?project_id={project.id}"


def test_get_returns_messages_defaults(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.get(_url('org-customization-messages-config', project))

    assert response.status_code == status.HTTP_200_OK
    options = response.data['options']
    for field, items in MESSAGES_SURFACES.items():
        assert [o['value'] for o in options if o['field'] == field] == [key for key, _ in items]
    assert all(o['enabled'] for o in options)
    assert not any(o['is_default'] for o in options)

    toggle_only = [o for o in options if o['field'] in ('panel', 'section')]
    assert all(o['editable'] == ['enabled'] for o in toggle_only)


def test_system_config_saves_messages(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.put(_url('org-customization-system-config', project), {'messages': {'options': [
        {'field': 'nav_rail', 'value': 'activity', 'enabled': False},
        {'field': 'nav_rail', 'value': 'dms', 'label': 'Direct Messages', 'order': 0},
        {'field': 'filter', 'value': 'has', 'enabled': False},
        {'field': 'filter', 'value': 'from_user', 'label': 'Sender', 'order': 1, 'color': '#FF0000'},
        {'field': 'panel', 'value': 'chat_widget', 'enabled': False, 'label': 'Custom Widget'},
        {'field': 'panel', 'value': 'chat_fab', 'enabled': True},
        {'field': 'section', 'value': 'project_selector', 'enabled': False, 'label': 'Custom Selector'},
    ]}}, format='json')

    assert response.status_code == status.HTTP_200_OK, response.data
    rows = {(r.field, r.value): r for r in OptionConfig.objects.filter(module='messages')}
    assert rows[('nav_rail', 'activity')].enabled is False
    assert (rows[('nav_rail', 'dms')].label, rows[('nav_rail', 'dms')].order) == ('Direct Messages', 0)
    assert rows[('filter', 'has')].enabled is False
    sender = rows[('filter', 'from_user')]
    assert (sender.label, sender.order, sender.color) == ('Sender', 1, None)

    widget = rows[('panel', 'chat_widget')]
    assert widget.enabled is False
    assert widget.label is None
    assert rows[('panel', 'chat_fab')].enabled is True

    selector = rows[('section', 'project_selector')]
    assert selector.enabled is False
    assert selector.label is None

@pytest.mark.parametrize('item', [
    {'field': 'nav_rail', 'value': 'unknown_tab'},
    {'field': 'filter', 'value': 'fromUser'},
    {'field': 'unknown_field', 'value': 'home'},
    {'field': 'panel', 'value': 'unknown_panel'},
    {'field': 'section', 'value': 'unknown_section'},
])
def test_system_config_rejects_invalid_messages(api_client, user, project, item):
    api_client.force_authenticate(user=user)

    response = api_client.put(_url('org-customization-system-config', project), {'messages': {'options': [item]}}, format='json')

    assert response.status_code == status.HTTP_400_BAD_REQUEST
    assert not OptionConfig.objects.exists()
