"""Tests for Experience Group configuration and publishing."""

import pytest
from rest_framework.test import APIClient

from core.models import ProjectMember
from experience_group.models import ExperienceGroup

from io import BytesIO

from PIL import Image
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.files.storage import default_storage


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

def make_test_logo():
    buffer = BytesIO()

    Image.new('RGB', (100, 100), color='blue').save(
        buffer, format='PNG'
    )

    return SimpleUploadedFile(
        'logo.png',
        buffer.getvalue(),
        content_type='image/png',
    )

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


class TestBranding:

    def test_save_branding(self, configuration_client, experience_group):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        assert experience_group.branding == {}

        branding = {
            'primary_color': '#2563EB',
            'welcome_headline': 'Welcome to VIP Support',
            'welcome_subtext': 'How can we help you today?',
            'footer_links': [
                {
                    'label': 'Privacy Policy',
                    'url': 'https://example.com/privacy',
                },
            ],
        }

        response = client.patch(
            url, {'branding': branding}, format='json'
        )
        assert response.status_code == 200
        assert response.data['branding'] == branding

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding == branding
        assert group.draft_snapshot is None

        response = client.get(url)
        assert response.status_code == 200
        assert response.data['branding'] == branding

    def test_branding_draft_and_publish(
        self, configuration_client, experience_group
    ):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        original_branding = {
            'primary_color': '#3CCED7',
            'welcome_headline': 'Original welcome',
        }

        response = client.patch(
            url, {'branding': original_branding}, format='json'
        )
        assert response.status_code == 200

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        for headline in ['First edit', 'Second edit']:
            updated_branding = {
                'primary_color': '#2563EB',
                'welcome_headline': headline,
            }

            response = client.patch(
                url, {'branding': updated_branding}, format='json'
            )
            assert response.status_code == 200

            group = ExperienceGroup.objects.get(pk=experience_group.pk)
            assert group.status == 'DRAFT'
            assert group.branding == original_branding
            assert group.draft_snapshot['branding'] == updated_branding

        response = client.get(f'{url}preview/')
        assert response.status_code == 200
        assert response.data['branding'] == updated_branding
        assert response.data['is_preview'] is True

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.status == 'PUBLISHED'
        assert group.branding == updated_branding
        assert group.draft_snapshot is None

    @pytest.mark.parametrize('branding', [
        [],
        {'primary_color': 'blue'},
        {'primary_color': '#12345'},
        {'primary_color': 123},
        {'welcome_headline': 123},
        {'welcome_subtext': None},
        {'footer_links': 'invalid'},
        {'footer_links': [{'label': 'Privacy Policy'}]},
        {'footer_links': [{'label': '', 'url': 'https://example.com'}]},
        {'footer_links': [{'label': 'Privacy', 'url': 'invalid'}]},
        {'footer_links': [{'label': 'Privacy', 'url': 'javascript:alert(1)'}]},
        {'unknown_field': 'invalid'},
        {'launcher_icon': 'custom'},
    ])
    def test_invalid_branding_is_rejected(
        self, configuration_client, experience_group, branding
    ):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        response = client.patch(
            url, {'branding': branding}, format='json'
        )
        assert response.status_code == 400
        assert 'branding' in response.data

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding == {}
        assert group.status == 'PUBLISHED'
        assert group.draft_snapshot is None

    def test_clear_branding(
        self, configuration_client, experience_group
    ):
        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        response = client.patch(
            url,
            {'branding': {'primary_color': '#2563EB'}},
            format='json',
        )
        assert response.status_code == 200

        response = client.patch(
            url, {'branding': {}}, format='json'
        )
        assert response.status_code == 200
        assert response.data['branding'] == {}

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding == {}


class TestLogoUpload:

    def test_upload_and_save_logo(
        self, configuration_client, experience_group,
        settings, tmp_path
    ):
        settings.MEDIA_ROOT = str(tmp_path)

        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        response = client.post(
            f'{url}upload-logo/',
            {'logo': make_test_logo()},
            format='multipart',
        )
        assert response.status_code == 201

        logo_url = response.data['logo_url']

        filename = logo_url.rsplit('/', 1)[-1]
        storage_path = (
            f'experience_group_logos/{experience_group.pk}/{filename}'
        )

        assert default_storage.exists(storage_path)

        # Uploading alone must not change the branding.
        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding == {}

        # Save the uploaded logo reference.
        response = client.patch(
            url,
            {'branding': {'logo_url': logo_url}},
            format='json',
        )
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding['logo_url'] == logo_url

    @pytest.mark.parametrize('published', [False, True])
    def test_missing_existing_logo_allows_branding_edit(
        self, configuration_client, experience_group,
        settings, tmp_path, published
    ):
        settings.MEDIA_ROOT = str(tmp_path)

        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        if published:
            response = client.post(f'{url}publish/')
            assert response.status_code == 200

        response = client.post(
            f'{url}upload-logo/',
            {'logo': make_test_logo()},
            format='multipart',
        )
        assert response.status_code == 201

        logo_url = response.data['logo_url']

        response = client.patch(
            url,
            {'branding': {'logo_url': logo_url}},
            format='json',
        )
        assert response.status_code == 200

        filename = logo_url.rsplit('/', 1)[-1]
        storage_path = (
            f'experience_group_logos/{experience_group.pk}/{filename}'
        )

        default_storage.delete(storage_path)
        assert not default_storage.exists(storage_path)

        updated_branding = {
            'logo_url': logo_url,
            'welcome_headline': 'Updated welcome',
        }

        response = client.patch(
            url,
            {'branding': updated_branding},
            format='json',
        )
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)

        if published:
            assert group.draft_snapshot['branding'] == updated_branding
        else:
            assert group.branding == updated_branding

    @pytest.mark.parametrize('case', [
        'invalid_image',
        'unsupported_format',
        'oversized_image',
    ])
    def test_invalid_logo_upload(
        self, configuration_client, experience_group,
        settings, tmp_path, case
    ):
        settings.MEDIA_ROOT = str(tmp_path)

        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/upload-logo/'

        if case == 'invalid_image':
            logo = SimpleUploadedFile(
                'logo.png',
                b'not an actual image',
                content_type='image/png',
            )

        elif case == 'unsupported_format':
            buffer = BytesIO()
            Image.new('RGB', (100, 100)).save(buffer, format='GIF')

            logo = SimpleUploadedFile(
                'logo.gif',
                buffer.getvalue(),
                content_type='image/gif',
            )

        else:
            logo = SimpleUploadedFile(
                'logo.png',
                make_test_logo().read() + b'\x00' * (5 * 1024 * 1024),
                content_type='image/png',
            )

        response = client.post(
            url, {'logo': logo}, format='multipart'
        )

        assert response.status_code == 400
        assert 'logo' in response.data

        if case == 'oversized_image':
            assert '5MB' in str(response.data['logo'])

        assert not any(
            path.is_file() for path in tmp_path.rglob('*')
        )


    def test_other_group_logo_is_rejected(
        self, configuration_client, experience_group,
        settings, tmp_path
    ):
        settings.MEDIA_ROOT = str(tmp_path)

        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        other_group = ExperienceGroup.objects.create(
            name='Other Support',
            organization_id=experience_group.organization_id,
            project_id=experience_group.project_id,
            created_by_id=experience_group.created_by_id,
        )

        other_slug = other_group.slug

        response = client.post(
            f'/api/experience-groups/{other_slug}/upload-logo/',
            {'logo': make_test_logo()},
            format='multipart',
        )
        assert response.status_code == 201, response.data

        other_logo_url = response.data['logo_url']

        response = client.patch(
            url,
            {'branding': {'logo_url': other_logo_url}},
            format='json',
        )
        assert response.status_code == 400, response.data
        assert 'branding' in response.data

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding == {}

    def test_replace_published_logo(
        self, configuration_client, experience_group,
        settings, tmp_path
    ):
        settings.MEDIA_ROOT = str(tmp_path)

        client = configuration_client
        url = f'/api/experience-groups/{experience_group.slug}/'

        # Upload the original logo.
        response = client.post(
            f'{url}upload-logo/',
            {'logo': make_test_logo()},
            format='multipart',
        )
        assert response.status_code == 201
        original_logo = response.data['logo_url']

        # Save and publish the original logo.
        response = client.patch(
            url,
            {'branding': {'logo_url': original_logo}},
            format='json',
        )
        assert response.status_code == 200

        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        # Upload a replacement logo.
        response = client.post(
            f'{url}upload-logo/',
            {'logo': make_test_logo()},
            format='multipart',
        )
        assert response.status_code == 201
        new_logo = response.data['logo_url']

        assert new_logo != original_logo

        # Save the replacement as a draft.
        response = client.patch(
            url,
            {'branding': {'logo_url': new_logo}},
            format='json',
        )
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)

        assert group.branding['logo_url'] == original_logo
        assert group.draft_snapshot['branding']['logo_url'] == new_logo

        # The original image must still exist.
        original_filename = original_logo.rsplit('/', 1)[-1]
        original_path = (
            f'experience_group_logos/{group.pk}/{original_filename}'
        )
        assert default_storage.exists(original_path)

        # Preview should return the replacement logo.
        response = client.get(f'{url}preview/')
        assert response.status_code == 200
        assert response.data['branding']['logo_url'] == new_logo

        # Publishing applies the replacement.
        response = client.post(f'{url}publish/')
        assert response.status_code == 200

        group = ExperienceGroup.objects.get(pk=experience_group.pk)
        assert group.branding['logo_url'] == new_logo
        assert group.draft_snapshot is None