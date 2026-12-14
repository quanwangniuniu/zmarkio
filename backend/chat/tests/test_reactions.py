"""Tests for reaction snapshots: aggregation, versioning and the realtime payload."""

from unittest.mock import patch

import pytest
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APIClient
from django.db import transaction

from chat.services import ReactionService
from core.models import Organization, Project, ProjectMember
from chat.models import Chat, ChatParticipant, ChatType, Message, MessageReaction
from chat.serializers import aggregate_reactions

from chat.tasks import notify_reaction_update

pytestmark = pytest.mark.django_db

User = get_user_model()


@pytest.fixture
def setup():
    """Two participants (alice, bob) in one chat, and one message from alice."""
    alice = User.objects.create_user(email='alice@example.com', username='alice', password='pass12345')
    bob = User.objects.create_user(email='bob@example.com', username='bob', password='pass12345')
    organization = Organization.objects.create(name='Reaction Org')
    project = Project.objects.create(name='Reaction Project', organization=organization)
    for user in (alice, bob):
        ProjectMember.objects.create(user=user, project=project, role='member', is_active=True)
    chat = Chat.objects.create(project=project, type=ChatType.PRIVATE)
    for user in (alice, bob):
        ChatParticipant.objects.create(chat=chat, user=user, is_active=True)
    message = Message.objects.create(chat=chat, sender=alice, content='hello')
    return alice, bob, message


def test_aggregate_reactions_groups_by_emoji_and_counts_users(setup):
    alice, bob, message = setup
    MessageReaction.objects.create(message=message, user=alice, emoji='👍')
    MessageReaction.objects.create(message=message, user=bob, emoji='👍')
    MessageReaction.objects.create(message=message, user=bob, emoji='🎉')

    rows = MessageReaction.objects.filter(message=message).select_related('user').order_by('id')
    result = {group['emoji']: group for group in aggregate_reactions(rows, current_user_id=alice.id)}

    assert result['👍']['count'] == 2
    assert {u['id'] for u in result['👍']['users']} == {alice.id, bob.id}
    assert result['👍']['reacted_by_me'] is True
    assert result['🎉']['count'] == 1
    assert result['🎉']['reacted_by_me'] is False


def test_aggregate_reactions_in_created_at_id_sequence(setup):
    alice, bob, message = setup
    MessageReaction.objects.create(message=message, user=alice, emoji='👍')
    MessageReaction.objects.create(message=message, user=bob, emoji='👍')
    MessageReaction.objects.create(message=message, user=bob, emoji='🎉')

    rows = MessageReaction.objects.filter(message=message).select_related('user').order_by('-id')
    reverse_rows = list(reversed(rows))
    result = aggregate_reactions(rows, current_user_id=alice.id)
    reverse_result = aggregate_reactions(reverse_rows, current_user_id=alice.id)

    # The reactions should be sorted by created_at and id
    assert [r['emoji'] for r in result] == ['👍', '🎉']
    assert [r['emoji'] for r in reverse_result] == ['👍', '🎉']
    assert [u['id'] for u in result[0]['users']] == [alice.id, bob.id]


def test_notify_reaction_update_skips_stale_snapshot_but_still_notifies(setup):
    alice, bob, message = setup
    Message.objects.filter(pk=message.id).update(reactions_version=5)
    reactions = [{'emoji': '👍', 'count': 1, 'users': [{'id': bob.id}]}]

    with (
        patch('chat.tasks.OnlineStatusService.get_online_users', return_value=[alice.id, bob.id]),
        patch('chat.tasks.broadcast_event_to_user_groups_sync', return_value=([alice.id, bob.id], {})) as broadcast,
        patch('notifications.services.create_notification') as notify,
    ):
        notify_reaction_update(message.id, bob.id, '👍', 'added', reactions, 4)

    broadcast.assert_not_called()
    notify.assert_called_once()


def test_notify_reaction_update_broadcasts_when_version_equals_current(setup):
    alice, bob, message = setup
    Message.objects.filter(pk=message.id).update(reactions_version=5)
    reactions = [{'emoji': '👍', 'count': 1, 'users': [{'id': bob.id}]}]

    with (
        patch('chat.tasks.OnlineStatusService.get_online_users', return_value=[alice.id, bob.id]),
        patch('chat.tasks.broadcast_event_to_user_groups_sync', return_value=([alice.id, bob.id], {})) as broadcast,
        patch('notifications.services.create_notification') as notify,
    ):
        notify_reaction_update(message.id, bob.id, '👍', 'added', reactions, 5)

    broadcast.assert_called_once()
    notify.assert_called_once()


def test_notify_reaction_update_broadcasts_full_snapshot_with_version(setup):
    alice, bob, message = setup
    # The service takes the snapshot under the lock and hands it to the task, so the task must pass it through unchanged.
    reactions = [
        {'emoji': '👍', 'count': 2, 'users': [{'id': alice.id}, {'id': bob.id}]},
    ]

    with (
        patch('chat.tasks.OnlineStatusService.get_online_users', return_value=[alice.id, bob.id]),
        patch('chat.tasks.broadcast_event_to_user_groups_sync', return_value=([alice.id, bob.id], {})) as broadcast,
    ):
        notify_reaction_update(message.id, bob.id, '👍', 'added', reactions, 2)

    broadcast.assert_called_once()
    payload = broadcast.call_args.args[2]['reaction']
    assert payload['message_id'] == message.id
    assert payload['chat_id'] == message.chat.id
    assert payload['reactions'] == reactions
    assert payload['reactions_version'] == 2


def test_react_api_returns_snapshot_with_increasing_version(setup):
    alice, _bob, message = setup
    client = APIClient()
    client.force_authenticate(user=alice)
    url = reverse('message-react', kwargs={'pk': message.id})

    with patch('chat.tasks.notify_reaction_update.delay'):
        added = client.post(url, {'emoji': '👍'}, format='json')
        removed = client.post(url, {'emoji': '👍'}, format='json')  # same emoji again = toggle off

    assert added.status_code == 200
    assert added.data['status'] == 'added'
    assert added.data['message']['reactions'][0]['count'] == 1
    assert removed.data['status'] == 'removed'
    assert removed.data['message']['reactions'] == []
    assert removed.data['reactions_version'] > added.data['reactions_version']


def test_remove_reaction_api_returns_snapshot_with_version(setup, django_capture_on_commit_callbacks):
    alice, _bob, message = setup
    MessageReaction.objects.create(message=message, user=alice, emoji='👍')
    client = APIClient()
    client.force_authenticate(user=alice)
    url = reverse('message-remove-reaction', kwargs={'pk': message.id, 'emoji': '👍'})

    with patch('chat.tasks.notify_reaction_update.delay') as notify:
        with django_capture_on_commit_callbacks(execute=True):
            response = client.delete(url)

    assert response.status_code == 200
    assert response.data['message']['reactions'] == []
    assert isinstance(response.data['reactions_version'], int)
    assert response.data['reactions_version'] > 0
    notify.assert_called_once()


def test_reaction_version_goes_up_by_one_per_change(setup):
    alice, bob, message = setup

    with patch('chat.tasks.notify_reaction_update.delay'):
        _, _, first = ReactionService.apply(message, alice, '👍', 'toggle')
        _, _, second = ReactionService.apply(message, bob, '👍', 'toggle')
        _, _, third = ReactionService.apply(message, alice, '👍', 'toggle')

    assert (first, second, third) == (1, 2, 3)
    message.refresh_from_db()
    assert message.reactions_version == 3

def test_no_broadcast_when_the_transaction_rolls_back(setup, django_capture_on_commit_callbacks):
    alice, _bob, message = setup

    with patch('chat.tasks.notify_reaction_update.delay') as notify:
        with django_capture_on_commit_callbacks(execute=True):
            with pytest.raises(RuntimeError):
                with transaction.atomic():
                    ReactionService.apply(message, alice, '👍', 'toggle')
                    raise RuntimeError('boom')   
                
    notify.assert_not_called()                     
    assert not MessageReaction.objects.filter(message=message).exists() 
    message.refresh_from_db()
    assert message.reactions_version == 0   

def test_direct_reaction_insert_bumps_version(setup):
    alice, bob, message = setup
    MessageReaction.objects.create(message=message, user=alice, emoji='👍')
    MessageReaction.objects.create(message=message, user=bob, emoji='👍')
    message.refresh_from_db()

    assert message.reactions_version == 2

def test_deleting_a_user_bumps_version_of_their_reactions(setup):
    alice, bob, message = setup
    MessageReaction.objects.create(message=message, user=alice, emoji='👍')
    MessageReaction.objects.create(message=message, user=bob, emoji='👍')
    bob_id = bob.id 
    bob.delete()
    message.refresh_from_db()

    assert not MessageReaction.objects.filter(message=message, user_id=bob_id).exists() 
    assert message.reactions_version == 3


def test_react_api_marks_reacted_by_me_for_the_actor(setup):
    alice, _bob, message = setup
    client = APIClient()
    client.force_authenticate(user=alice)
    url = reverse('message-react', kwargs={'pk': message.id})

    with patch('chat.tasks.notify_reaction_update.delay'):
        response = client.post(url, {'emoji': '👍'}, format='json')

    assert response.status_code == 200
    assert response.data['message']['reactions'][0]['reacted_by_me'] is True


def test_reaction_broadcast_omits_reacted_by_me(setup, django_capture_on_commit_callbacks):
    alice, _bob, message = setup
    client = APIClient()
    client.force_authenticate(user=alice)
    url = reverse('message-react', kwargs={'pk': message.id})

    with patch('chat.tasks.notify_reaction_update.delay') as notify:
        with django_capture_on_commit_callbacks(execute=True):
            client.post(url, {'emoji': '👍'}, format='json')

    notify.assert_called_once()
    broadcast = notify.call_args.kwargs['reactions']
    assert broadcast[0]['count'] == 1
    assert 'reacted_by_me' not in broadcast[0]
