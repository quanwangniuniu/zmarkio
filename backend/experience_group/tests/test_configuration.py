"""Tests for Experience Group configuration and publishing."""

import pytest
from rest_framework.test import APIClient

from core.models import ProjectMember
from experience_group.models import ExperienceGroup


pytestmark = pytest.mark.django_db


@pytest.fixture
def configuration_client(user, project):
    ProjectMember.objects.get_or_create(
        user=user,
        project=project,
        defaults={
            'role': 'Team Leader',
            'is_active': True,
        },
    )

    user.active_project = project
    user.save(update_fields=['active_project'])

    client = APIClient()
    client.force_authenticate(user=user)
    return client


class TestPublishing:

    def test_repeated_draft_saves(self, configuration_client, experience_group):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        # Set the original description before publishing.
        response = client.patch(
            url, {'description': 'Original description'}, format='json'
        )
        assert response.status_code == 200

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        # Repeated saves must not overwrite the published description.
        for description in ['First edit', 'Second edit']:
            response = client.patch(
                url, {'description': description}, format='json'
            )
            assert response.status_code == 200

            group = ExperienceGroup.objects.get(pk=experience_group.pk)
            assert group.status == 'DRAFT'
            assert group.description == 'Original description'
            assert group.draft_snapshot['description'] == description

        # Publishing applies the latest saved draft.
        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.status == 'PUBLISHED'
        assert group.description == 'Second edit'
        assert group.draft_snapshot is None

    def test_draft_changes_are_merged(
        self, configuration_client, experience_group
    ):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        response = client.patch(
            url, {'name': 'Updated Support'}, format='json'
        )
        assert response.status_code == 200

        response = client.patch(
            url, {'description': 'Updated description'}, format='json'
        )
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)

        assert group.name == 'VIP Support'
        assert group.draft_snapshot == {
            'name': 'Updated Support',
            'description': 'Updated description',
        }

    def test_invalid_draft_is_rejected(
        self, configuration_client, experience_group
    ):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        response = client.patch(
            url, {'name': ''}, format='json'
        )
        assert response.status_code == 400

        group = ExperienceGroup.objects.get(pk=experience_group.pk)

        assert group.name == 'VIP Support'
        assert group.status == 'PUBLISHED'
        assert group.draft_snapshot is None