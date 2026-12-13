"""
ReactionService locks the message row (SELECT ... FOR UPDATE) so two reaction
changes on the same message run one after another. These tests fire real API
requests from two threads at the same moment and check that nothing returns
500, no reaction is lost or duplicated, and the version goes up once per change.

Row locking only works on PostgreSQL, so the tests are skipped on other databases.
"""
import threading
import unittest
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.db import connection, connections
from django.urls import reverse
from rest_framework.test import APIClient, APITransactionTestCase

from chat.models import Chat, ChatParticipant, ChatType, Message, MessageReaction
from core.models import Organization, Project, ProjectMember

User = get_user_model()


@unittest.skipUnless(
    connection.vendor == 'postgresql',
    'select_for_update row locking requires PostgreSQL (no-op on SQLite).',
)
class ReactionRaceTest(APITransactionTestCase):
    """Concurrent reaction changes on one message must run one at a time."""

    def _fixture_teardown(self):
        # Creating an Organization provisions a tenant schema with FKs into
        # public tables, so the default TRUNCATE fails. Flush with CASCADE,
        # same workaround as task/tests/test_approval_race.py.
        for db_name in self._databases_names(include_mirrors=False):
            call_command(
                'flush', verbosity=0, interactive=False, database=db_name,
                reset_sequences=False, allow_cascade=True,
                inhibit_post_migrate=self.available_apps is not None,
            )

    def setUp(self):
        self.alice = User.objects.create_user(email='alice-race@example.com', username='alice-race', password='pw')
        self.bob = User.objects.create_user(email='bob-race@example.com', username='bob-race', password='pw')
        organization = Organization.objects.create(name='Reaction Race Org')
        project = Project.objects.create(name='Reaction Race Project', organization=organization)
        chat = Chat.objects.create(project=project, type=ChatType.PRIVATE)
        for user in (self.alice, self.bob):
            ProjectMember.objects.create(user=user, project=project, role='member', is_active=True)
            ChatParticipant.objects.create(chat=chat, user=user, is_active=True)
        self.message = Message.objects.create(chat=chat, sender=self.alice, content='hello')

        # Each change commits for real here, so on_commit would queue a real Celery task.
        notify_patcher = patch('chat.tasks.notify_reaction_update.delay')
        notify_patcher.start()
        self.addCleanup(notify_patcher.stop)

    def _send(self, user, method, url, results, index, barrier, data=None):
        """Send one request from its own thread (and so its own DB connection)."""
        try:
            client = APIClient()
            client.force_authenticate(user=user)
            barrier.wait(timeout=5)  # line both threads up so they hit the lock together
            response = getattr(client, method)(url, data, format='json')
            results[index] = response.status_code
        finally:
            connections.close_all()

    def _run_together(self, *requests):
        """Run each (user, method, url, data) request in its own thread at the same time."""
        results = [None] * len(requests)
        barrier = threading.Barrier(len(requests))
        threads = [
            threading.Thread(target=self._send, args=(user, method, url, results, i, barrier, data))
            for i, (user, method, url, data) in enumerate(requests)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=10)
        return results

    def react_url(self):
        return reverse('message-react', kwargs={'pk': self.message.id})

    def remove_url(self, emoji):
        return reverse('message-remove-reaction', kwargs={'pk': self.message.id, 'emoji': emoji})

    def test_two_users_adding_the_same_emoji_at_once_both_count(self):
        """T1: both adds succeed and neither is lost."""
        results = self._run_together(
            (self.alice, 'post', self.react_url(), {'emoji': '👍'}),
            (self.bob, 'post', self.react_url(), {'emoji': '👍'}),
        )

        self.assertEqual(results, [200, 200])
        self.assertEqual(MessageReaction.objects.filter(message=self.message, emoji='👍').count(), 2)
        self.message.refresh_from_db()
        self.assertEqual(self.message.reactions_version, 2)

    def test_double_click_by_one_user_toggles_without_500(self):
        """T1: the same user clicking twice at once adds then removes, never a duplicate-key 500."""
        results = self._run_together(
            (self.alice, 'post', self.react_url(), {'emoji': '👍'}),
            (self.alice, 'post', self.react_url(), {'emoji': '👍'}),
        )

        self.assertEqual(results, [200, 200])
        self.assertFalse(MessageReaction.objects.filter(message=self.message).exists())
        self.message.refresh_from_db()
        self.assertEqual(self.message.reactions_version, 2)

    def test_remove_and_add_at_once_both_apply(self):
        """T3: a remove and an add on the same message both apply in some order."""
        MessageReaction.objects.create(message=self.message, user=self.alice, emoji='👍')

        results = self._run_together(
            (self.alice, 'delete', self.remove_url('👍'), None),
            (self.bob, 'post', self.react_url(), {'emoji': '👍'}),
        )

        self.assertEqual(results, [200, 200])
        remaining = list(MessageReaction.objects.filter(message=self.message).values_list('user_id', flat=True))
        self.assertEqual(remaining, [self.bob.id])
        self.message.refresh_from_db()
        # The direct create above counts too: 1 (setup) + 2 (remove and add)
        self.assertEqual(self.message.reactions_version, 3)

