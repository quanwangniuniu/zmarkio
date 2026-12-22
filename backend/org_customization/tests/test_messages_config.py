import pytest
from django.urls import reverse
from rest_framework import status

from org_customization.models import (
    ChatNavConfig,
    ChatSearchFilterConfig,
    ChatPanelConfig,
    OptionConfig,
)
from org_customization.services import MESSAGES_SURFACES

pytestmark = pytest.mark.django_db


def _url(name, project):
    return f"{reverse(name)}?project_id={project.id}"


def test_get_returns_messages_defaults(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.get(_url('org-customization-messages-config', project))

    assert response.status_code == status.HTTP_200_OK

    nav_items = response.data['nav_items']
    search_filters = response.data['search_filters']
    panels = response.data['panels']

    assert [item['key'] for item in nav_items] == [
        key for key, _ in MESSAGES_SURFACES['nav_rail']
    ]
    assert [item['key'] for item in search_filters] == [
        key for key, _ in MESSAGES_SURFACES['filter']
    ]
    assert [item['key'] for item in panels] == [
        key for key, _ in MESSAGES_SURFACES['panel'] + MESSAGES_SURFACES['section']
    ]

    assert all(item['enabled'] for item in nav_items)
    assert all(item['enabled'] for item in search_filters)
    assert all(item['enabled'] for item in panels)

    assert all('label' not in item and 'order' not in item for item in panels)


def test_system_config_saves_messages(api_client, user, project):
    api_client.force_authenticate(user=user)

    response = api_client.put(
        _url('org-customization-system-config', project),
        {
            'messages': {
                'nav_items': [
                    {'key': 'activity', 'enabled': False, 'order': 2},
                    {'key': 'dms', 'label': 'Direct Messages', 'enabled': True, 'order': 0},
                ],
                'search_filters': [
                    {'key': 'has', 'enabled': False, 'order': 3},
                    {'key': 'from_user', 'label': 'Sender', 'enabled': True, 'order': 1},
                ],
                'panels': [
                    {'key': 'chat_widget', 'enabled': False},
                    {'key': 'chat_fab', 'enabled': True},
                    {'key': 'project_selector', 'enabled': False},
                ],
            }
        },
        format='json',
    )

    assert response.status_code == status.HTTP_200_OK, response.data

    nav_rows = {
        r.key: r for r in ChatNavConfig.objects.filter(
            organization_id=project.organization_id,
            project_id=project.id,
        )
    }
    filter_rows = {
        r.key: r for r in ChatSearchFilterConfig.objects.filter(
            organization_id=project.organization_id,
            project_id=project.id,
        )
    }
    panel_rows = {
        r.key: r for r in ChatPanelConfig.objects.filter(
            organization_id=project.organization_id,
            project_id=project.id,
        )
    }

    assert nav_rows['activity'].enabled is False
    assert (nav_rows['dms'].label, nav_rows['dms'].order) == ('Direct Messages', 0)

    assert filter_rows['has'].enabled is False
    assert (filter_rows['from_user'].label, filter_rows['from_user'].order) == ('Sender', 1)

    assert panel_rows['chat_widget'].enabled is False
    assert panel_rows['chat_fab'].enabled is True
    assert panel_rows['project_selector'].enabled is False

@pytest.mark.parametrize('group, item', [
    ('nav_items', {'key': 'unknown_tab'}),
    ('search_filters', {'key': 'fromUser'}),
    ('nav_items', {'key': 'has'}),
    ('panels', {'key': 'unknown_panel'}),
    ('panels', {'key': 'unknown_section'}),
])
def test_system_config_rejects_invalid_messages(api_client, user, project, group, item):
    api_client.force_authenticate(user=user)

    response = api_client.put(
        _url('org-customization-system-config', project),
        {'messages': {group: [item]}},
        format='json',
    )

    assert response.status_code == status.HTTP_400_BAD_REQUEST

    assert not ChatNavConfig.objects.exists()
    assert not ChatSearchFilterConfig.objects.exists()
    assert not ChatPanelConfig.objects.exists()