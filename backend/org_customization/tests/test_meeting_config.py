from django.test import TestCase
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from core.models import CustomUser, Organization, OrganizationMembership, Project, ProjectMember
from meetings.models import Meeting, MeetingTypeDefinition
from org_customization.models import MeetingStatusConfig, MeetingTypeConfig

SYSTEM_CONFIG_PATH = reverse('org-customization-system-config')


class MeetingConfigTestBase(TestCase):
    def setUp(self):
        self.organization = Organization.objects.create(name='Org', slug='org')
        self.user = CustomUser.objects.create_user(email='host@example.com', password='password', username='host')
        self.project = Project.objects.create(name='Meetings Project', organization=self.organization, owner=self.user)
        ProjectMember.objects.create(user=self.user, project=self.project, role='owner', is_active=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def disable(self, key, project=None):
        MeetingTypeConfig.objects.create(
            organization=self.organization, project=project or self.project, key=key, enabled=False,
        )

    def create_meeting(self, meeting_type):
        return self.client.post(
            f'/api/projects/{self.project.slug}/meetings/',
            {'title': 'Sync', 'objective': 'Discuss', 'meeting_type': meeting_type},
            format='json',
        )

    def update_meeting(self, meeting, data):
        return self.client.patch(f'/api/projects/{self.project.slug}/meetings/{meeting.slug}/', data, format='json')


class DisabledMeetingTypeTest(MeetingConfigTestBase):
    def test_create_rejects_disabled_type(self):
        self.disable('stand-up')

        response = self.create_meeting('Stand-up')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('meeting_type', response.data)
        self.assertFalse(Meeting.objects.filter(project=self.project).exists())

    def test_create_allows_enabled_type(self):
        self.disable('stand-up')

        self.assertEqual(self.create_meeting('Planning').status_code, status.HTTP_201_CREATED)

    def test_custom_template_type_is_not_affected(self):
        self.disable('stand-up')

        self.assertEqual(self.create_meeting('custom_tpl:abc').status_code, status.HTTP_201_CREATED)

    def test_type_disabled_in_another_project_is_ignored(self):
        other_project = Project.objects.create(name='Other Project', organization=self.organization)
        self.disable('stand-up', other_project)

        self.assertEqual(self.create_meeting('Stand-up').status_code, status.HTTP_201_CREATED)

    def test_existing_meeting_can_still_be_edited(self):
        meeting = Meeting.objects.get(id=self.create_meeting('Stand-up').data['id'])
        self.disable('stand-up')

        response = self.update_meeting(meeting, {'title': 'Renamed', 'meeting_type': 'Stand-up'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_update_rejects_switch_to_disabled_type(self):
        meeting = Meeting.objects.get(id=self.create_meeting('Planning').data['id'])
        self.disable('stand-up')

        response = self.update_meeting(meeting, {'meeting_type': 'Stand-up'})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        meeting.refresh_from_db()
        self.assertEqual(meeting.type_definition.slug, 'planning')


class RenamedMeetingTypeTest(MeetingConfigTestBase):
    def rename(self, key, label, enabled=True):
        MeetingTypeConfig.objects.create(
            organization=self.organization, project=self.project, key=key, label=label, enabled=enabled,
        )

    def test_create_with_renamed_label_uses_built_in_type(self):
        self.rename('stand-up', 'Daily Scrum')

        response = self.create_meeting('Daily Scrum')

        self.assertEqual(response.status_code, status.HTTP_201_CREATED)
        meeting = Meeting.objects.get(id=response.data['id'])
        self.assertEqual(meeting.type_definition.slug, 'stand-up')
        self.assertFalse(MeetingTypeDefinition.objects.filter(project=self.project, slug='daily-scrum').exists())

    def test_create_rejects_renamed_label_of_disabled_type(self):
        self.rename('stand-up', 'Daily Scrum', enabled=False)

        response = self.create_meeting('Daily Scrum')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('meeting_type', response.data)

    def test_update_to_renamed_label_uses_built_in_type(self):
        meeting = Meeting.objects.get(id=self.create_meeting('Planning').data['id'])
        self.rename('stand-up', 'Daily Scrum')

        response = self.update_meeting(meeting, {'meeting_type': 'Daily Scrum'})

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        meeting.refresh_from_db()
        self.assertEqual(meeting.type_definition.slug, 'stand-up')


class MeetingSystemConfigTest(MeetingConfigTestBase):
    def setUp(self):
        super().setUp()
        self.user.current_organization = self.organization
        self.user.save(update_fields=['current_organization'])
        OrganizationMembership.objects.create(user=self.user, organization=self.organization, role='member', is_active=True)
        self.url = f'{SYSTEM_CONFIG_PATH}?project_id={self.project.id}'

    def test_returns_all_types_by_default(self):
        response = self.client.get(self.url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        meeting_types = response.data['meeting']['meeting_types']
        self.assertEqual([t['key'] for t in meeting_types], [key for key, _ in MeetingTypeDefinition.SYSTEM_TYPES])
        self.assertTrue(all(t['enabled'] and t['label'] is None for t in meeting_types))

    def test_put_saves_type_config(self):
        response = self.client.put(self.url, {'meeting': {'meeting_types': [
            {'key': 'stand-up', 'label': 'Daily Sync', 'enabled': False, 'order': 0},
        ]}}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = MeetingTypeConfig.objects.get(project_id=self.project.id, key='stand-up')
        self.assertEqual((row.label, row.enabled), ('Daily Sync', False))
        stand_up = next(t for t in response.data['meeting']['meeting_types'] if t['key'] == 'stand-up')
        self.assertEqual((stand_up['label'], stand_up['enabled']), ('Daily Sync', False))

    def test_put_rejects_unknown_type(self):
        response = self.client.put(self.url, {'meeting': {'meeting_types': [
            {'key': 'all-hands', 'enabled': False},
        ]}}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(MeetingTypeConfig.objects.exists())

    def test_meeting_config_endpoint_returns_type_config(self):
        self.disable('stand-up')

        response = self.client.get(f"{reverse('org-customization-meeting-config')}?project_id={self.project.id}")

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        stand_up = next(t for t in response.data['meeting_types'] if t['key'] == 'stand-up')
        self.assertFalse(stand_up['enabled'])


    def test_returns_all_statuses_by_default(self):
        response = self.client.get(self.url)

        meeting_statuses = response.data['meeting']['meeting_statuses']
        self.assertEqual([s['key'] for s in meeting_statuses], [key for key, _ in Meeting.STATUS_CHOICES])
        self.assertTrue(all(s['label'] is None for s in meeting_statuses))

    def test_put_saves_status_label(self):
        response = self.client.put(self.url, {'meeting': {'meeting_statuses': [
            {'key': 'in_progress', 'label': 'Live'},
        ]}}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(MeetingStatusConfig.objects.get(project_id=self.project.id, key='in_progress').label, 'Live')
        in_progress = next(s for s in response.data['meeting']['meeting_statuses'] if s['key'] == 'in_progress')
        self.assertEqual(in_progress['label'], 'Live')

    def test_put_rejects_unknown_status(self):
        response = self.client.put(self.url, {'meeting': {'meeting_statuses': [
            {'key': 'cancelled', 'label': 'Cancelled'},
        ]}}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(MeetingStatusConfig.objects.exists())


class EnabledMeetingTypesEndpointTest(MeetingConfigTestBase):
    def get_types(self):
        response = self.client.get(f'/api/projects/{self.project.slug}/meetings/types/')
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        return response.data['meeting_types']

    def test_returns_only_enabled_types_with_custom_label_and_order(self):
        self.disable('stand-up')
        MeetingTypeConfig.objects.create(
            organization=self.organization, project=self.project, key='planning', label='Sprint Planning', order=9,
        )
        MeetingTypeDefinition.objects.create(project=self.project, slug='qa-sync', label='QA Sync')

        self.assertEqual(self.get_types(), [
            {'slug': 'client-meeting', 'label': 'Client Meeting'},
            {'slug': 'review-retrospective', 'label': 'Review & Retrospective'},
            {'slug': 'planning', 'label': 'Sprint Planning'},
            {'slug': 'qa-sync', 'label': 'QA Sync'},
        ])
