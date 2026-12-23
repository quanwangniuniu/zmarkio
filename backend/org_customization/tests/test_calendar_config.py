from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient, force_authenticate

from calendars.models import Calendar, Event, RecurrenceRule
from calendars.tests import CalendarTestBase
from calendars.views import EventViewSet
from core.models import OrganizationMembership, Project, ProjectMember
from org_customization.models import CalendarRecurrenceFrequencyConfig

SYSTEM_CONFIG_PATH = reverse('org-customization-system-config')


class CalendarConfigTestBase(CalendarTestBase):
    def setUp(self):
        super().setUp()
        self.project = Project.objects.create(name='Calendar Project', organization=self.organization, owner=self.user)
        ProjectMember.objects.create(user=self.user, project=self.project, role='owner', is_active=True)
        self.team_calendar = Calendar.objects.create(
            organization=self.organization,
            owner=self.user,
            project=self.project,
            name='Team Calendar',
            timezone='UTC',
            is_primary=False,
        )

    def disable(self, key, project=None):
        CalendarRecurrenceFrequencyConfig.objects.create(
            organization=self.organization, project=project or self.project, key=key, enabled=False,
        )

    def create_event(self, calendar, frequency):
        payload = {
            'calendar_id': str(calendar.id),
            'title': 'Sync',
            'start_datetime': '2026-01-15T09:00:00Z',
            'end_datetime': '2026-01-15T10:00:00Z',
            'timezone': 'UTC',
        }
        if frequency:
            payload['recurrence'] = {'frequency': frequency, 'interval': 1}
        request = self.factory.post('/api/v1/events/', payload, format='json')
        force_authenticate(request, user=self.user)
        return EventViewSet.as_view({'post': 'create'})(request)

    def update_event(self, event, data):
        request = self.factory.patch(f'/api/v1/events/{event.id}/', data, format='json')
        force_authenticate(request, user=self.user)
        return EventViewSet.as_view({'patch': 'partial_update'})(request, pk=event.id)


class DisabledRecurrenceFrequencyTest(CalendarConfigTestBase):
    def test_create_rejects_disabled_frequency(self):
        self.disable('WEEKLY')

        response = self.create_event(self.team_calendar, 'WEEKLY')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.data['details'][0]['field'], 'recurrence')
        self.assertFalse(Event.objects.filter(calendar=self.team_calendar).exists())

    def test_create_allows_enabled_frequency(self):
        self.disable('WEEKLY')

        self.assertEqual(self.create_event(self.team_calendar, 'DAILY').status_code, status.HTTP_201_CREATED)

    def test_create_allows_non_recurring_event(self):
        self.disable('WEEKLY')

        self.assertEqual(self.create_event(self.team_calendar, None).status_code, status.HTTP_201_CREATED)

    def test_personal_calendar_is_not_affected(self):
        self.disable('WEEKLY')

        self.assertEqual(self.create_event(self.calendar, 'WEEKLY').status_code, status.HTTP_201_CREATED)

    def test_frequency_disabled_in_another_project_is_ignored(self):
        other_project = Project.objects.create(name='Other Project', organization=self.organization, owner=self.user)
        self.disable('WEEKLY', other_project)

        self.assertEqual(self.create_event(self.team_calendar, 'WEEKLY').status_code, status.HTTP_201_CREATED)

    def test_existing_event_can_still_be_edited(self):
        event = Event.objects.get(id=self.create_event(self.team_calendar, 'WEEKLY').data['id'])
        self.disable('WEEKLY')

        response = self.update_event(event, {
            'title': 'Renamed',
            'recurrence': {'frequency': 'WEEKLY', 'interval': 1},
        })

        self.assertEqual(response.status_code, status.HTTP_200_OK)

    def test_update_rejects_switch_to_disabled_frequency(self):
        event = Event.objects.get(id=self.create_event(self.team_calendar, 'DAILY').data['id'])
        self.disable('WEEKLY')

        response = self.update_event(event, {'recurrence': {'frequency': 'WEEKLY', 'interval': 1}})

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        event.recurrence_rule.refresh_from_db()
        self.assertEqual(event.recurrence_rule.frequency, 'DAILY')


class CalendarSystemConfigTest(CalendarConfigTestBase):
    def setUp(self):
        super().setUp()
        self.user.current_organization = self.organization
        self.user.save(update_fields=['current_organization'])
        OrganizationMembership.objects.create(user=self.user, organization=self.organization, role='member', is_active=True)
        self.url = f'{SYSTEM_CONFIG_PATH}?project_id={self.project.id}'
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_returns_all_frequencies_by_default(self):
        response = self.client.get(self.url)

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        frequencies = response.data['calendar']['recurrence_frequencies']
        self.assertEqual([f['key'] for f in frequencies], [key for key, _ in RecurrenceRule.FREQUENCY_CHOICES])
        self.assertTrue(all(f['enabled'] and f['label'] is None for f in frequencies))

    def test_put_saves_frequency_config(self):
        response = self.client.put(self.url, {'calendar': {'recurrence_frequencies': [
            {'key': 'WEEKLY', 'label': 'Every week', 'enabled': False, 'order': 0},
        ]}}, format='json')

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        row = CalendarRecurrenceFrequencyConfig.objects.get(project_id=self.project.id, key='WEEKLY')
        self.assertEqual((row.label, row.enabled), ('Every week', False))
        weekly = next(f for f in response.data['calendar']['recurrence_frequencies'] if f['key'] == 'WEEKLY')
        self.assertEqual((weekly['label'], weekly['enabled']), ('Every week', False))

    def test_put_rejects_unknown_frequency(self):
        response = self.client.put(self.url, {'calendar': {'recurrence_frequencies': [
            {'key': 'HOURLY', 'enabled': False},
        ]}}, format='json')

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(CalendarRecurrenceFrequencyConfig.objects.exists())
