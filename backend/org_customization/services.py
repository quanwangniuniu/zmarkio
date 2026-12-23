from dataclasses import dataclass
from operator import attrgetter

from django.core.cache import cache
from django.db import transaction
from django.utils.text import slugify
from rest_framework import serializers

from calendars.models import RecurrenceRule
from campaign.models import Campaign, PerformanceCheckIn, PerformanceSnapshot
from csm.models import Ticket
from decision.models import Decision, Review, Signal
from meetings.models import Meeting, MeetingTypeDefinition
from task.models import Task

from .models import (
    CalendarRecurrenceFrequencyConfig,
    ChatNavConfig,
    ChatPanelConfig,
    ChatSearchFilterConfig,
    MeetingStatusConfig,
    MeetingTypeConfig,
    OptionConfig,
    TaskFieldOptionConfig,
    TaskPriorityConfig,
    TaskStatusConfig,
    TaskTypeConfig,
)

OPTION_ATTRIBUTES = ('label', 'color', 'enabled', 'order')
LIST_ATTRIBUTES = ('label', 'enabled', 'order')
LOOKUP_ATTRIBUTES = ('label', 'color')


@dataclass(frozen=True)
class OptionField:
    model: type
    field: str
    project: str
    editable: tuple = OPTION_ATTRIBUTES
    choices: tuple = None
    default: str = None

    @property
    def model_field(self):
        return self.model._meta.get_field(self.field)

    @property
    def default_value(self):
        return self.model_field.default if self.model else self.default

    @property
    def option_choices(self):
        return self.choices or self.model_field.choices


NAVIGATION_GROUPS = {
    'overview': (('overview', 'Overview'),),
    'manage': (
        ('campaigns', 'Campaigns'),
        ('meta_ads', 'Meta Ads'),
        ('tasks', 'Tasks'),
        ('decisions', 'Decisions'),
        ('budget_pools', 'Budget Pools'),
        ('spreadsheets', 'Spreadsheets'),
    ),
    'content': (('ads_draft', 'Ads Draft'), ('email_draft', 'Email Draft'), ('notion', 'Notion')),
    'collaborate': (('meetings', 'Meetings'), ('calendar', 'Calendar'), ('messages', 'Messages'), ('miro', 'Miro')),
    'tools': (('workflows', 'Workflows'), ('timeline', 'Timeline')),
}

TASK_SURFACES = {
    'tab': (
        ('summary', 'Summary'),
        ('tasks', 'Tasks'),
        ('board', 'Board'),
        ('gantt', 'Gantt'),
        ('insights', 'Insights'),
        ('my_actions', 'My Actions'),
        ('planning', 'Planning'),
        ('status_reports', 'Status Reports'),
    ),
    'filter': (
        ('assignee', 'Assignee'),
        ('owner', 'Owner'),
        ('type', 'Work type'),
        ('status', 'Status'),
        ('priority', 'Priority'),
        ('tags', 'Tags'),
        ('project', 'Project'),
        ('subtasks', 'Subtasks'),
        ('due_date', 'Due date'),
        ('created_date', 'Created date'),
    ),
}

MEETING_SURFACES = {
    'filter': (
        ('date_from', 'Scheduled from'),
        ('date_to', 'Scheduled to'),
        ('is_archived', 'Archived'),
        ('has_generated_decisions', 'Has generated decisions'),
        ('has_generated_tasks', 'Has generated tasks'),
    ),
    'panel': (
        ('knowledge_nav', 'Generated from this meeting'),
    ),
    'section': (
        ('action_items', 'Action items'),
    ),
}

MESSAGES_SURFACES = {
    'nav_rail': (
        ('home', 'Home'),
        ('dms', 'DMs'),
        ('activity', 'Activity'),
        ('files', 'Files'),
    ),
    'filter': (
        ('from_user', 'From someone'),
        ('in_chat', 'In channel'),
        ('in_conversation', 'In conversation'),
        ('has', 'Has file'),
        ('date_after', 'After date'),
        ('date_before', 'Before date'),
    ),
    'panel': (
        ('chat_widget', 'Chat Widget'),
        ('chat_fab', 'Chat FAB'),
    ),
    'section': (
        ('project_selector', 'Project Selector'),
    ),
}

MODULE_OPTION_FIELDS = {
    'csm': {
        'ticket_priority': OptionField(Ticket, 'priority', 'queue.project'),
    },
    'decisions': {
        'signal_metric': OptionField(Signal, 'metric', 'decision.project', LIST_ATTRIBUTES),
        'signal_movement': OptionField(Signal, 'movement', 'decision.project', LIST_ATTRIBUTES),
        'signal_period': OptionField(Signal, 'period', 'decision.project', LIST_ATTRIBUTES),
        'review_quality': OptionField(Review, 'quality', 'decision.project', LOOKUP_ATTRIBUTES),
        'risk_level': OptionField(Decision, 'risk_level', 'project', LOOKUP_ATTRIBUTES),
    },
    'campaigns': {
        'objective': OptionField(Campaign, 'objective', 'project', LIST_ATTRIBUTES),
        'platform': OptionField(Campaign, 'platforms', 'project', LIST_ATTRIBUTES, tuple(Campaign.Platform.choices)),
        'snapshot_milestone': OptionField(PerformanceSnapshot, 'milestone_type', 'campaign.project', LIST_ATTRIBUTES),
        'snapshot_metric': OptionField(PerformanceSnapshot, 'metric_type', 'campaign.project', LIST_ATTRIBUTES),
        'status': OptionField(Campaign, 'status', 'project', LOOKUP_ATTRIBUTES),
        'checkin_sentiment': OptionField(PerformanceCheckIn, 'sentiment', 'campaign.project', LOOKUP_ATTRIBUTES),
    },
    'navigation': {
        group: OptionField(None, group, None, LIST_ATTRIBUTES, items, 'overview' if group == 'overview' else None)
        for group, items in NAVIGATION_GROUPS.items()
    },
    'tasks': {
        **{field: OptionField(None, field, None, LIST_ATTRIBUTES, items) for field, items in TASK_SURFACES.items()},
        'filter_status': OptionField(None, 'filter_status', None, ('enabled', 'order'), tuple(Task.Status.choices)),
    },
    'meetings': {
        field: OptionField(None, field, None, LIST_ATTRIBUTES, items) for field, items in MEETING_SURFACES.items()
    },
}

STATUS_CATEGORIES = {
    'TO_DO': ('To Do', '#94A3B8'),
    'IN_PROGRESS': ('In Progress', '#3B82F6'),
    'DONE': ('Done', '#10B981'),
    'RESEARCH': ('Research', '#8B5CF6'),
    'CANCELLED': ('Cancelled', '#6B7280'),
}

CONFIG_CACHE_TTL = 300

DEFAULT_STATUS_CATEGORIES = {
    Task.Status.DRAFT: 'TO_DO',
    Task.Status.SUBMITTED: 'TO_DO',
    Task.Status.UNDER_REVIEW: 'IN_PROGRESS',
    Task.Status.APPROVED: 'DONE',
    Task.Status.LOCKED: 'DONE',
    Task.Status.REJECTED: 'RESEARCH',
    Task.Status.CANCELLED: 'CANCELLED',
}


def _project_rows(model, project):
    if project is None or project.organization_id is None:
        return model.objects.none()
    return model.objects.filter(organization_id=project.organization_id, project_id=project.id)


def _config_cache_key(project):
    # Bump the version when the cached shape changes, so old entries are not read after a deploy.
    return f'orgcfg:v3:{project.organization_id}:{project.id}'


def clear_config_cache(project):
    key = _config_cache_key(project)
    cache.delete(key)
    transaction.on_commit(lambda: cache.delete(key))


def _rows_by_key(model, project):
    return {row.key: row for row in _project_rows(model, project)}


def get_task_config(project):
    type_rows = _rows_by_key(TaskTypeConfig, project)
    status_rows = _rows_by_key(TaskStatusConfig, project)
    priority_rows = _rows_by_key(TaskPriorityConfig, project)

    task_types = []
    for index, (key, default_label) in enumerate(Task._meta.get_field('type').choices):
        row = type_rows.get(key)
        task_types.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
            'short_label': row.short_label if row else None,
            'color': row.color if row else None,
            'enabled': row.enabled if row else True,
            'order': row.order if row else index,
        })

    task_statuses = []
    for key, default_label in Task.Status.choices:
        row = status_rows.get(key)
        task_statuses.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
            'default_category': DEFAULT_STATUS_CATEGORIES[key],
            'category': row.category if row else None,
        })

    task_priorities = []
    for key, default_label in Task.Priority.choices:
        row = priority_rows.get(key)
        task_priorities.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
        })

    task_field_options = list(
        _project_rows(TaskFieldOptionConfig, project)
        .order_by('task_type', 'field', 'order')
        .values('task_type', 'field', 'value', 'label', 'enabled', 'order')
    )

    task_types.sort(key=lambda item: item['order'])
    return {
        'task_types': task_types,
        'task_statuses': task_statuses,
        'task_priorities': task_priorities,
        'task_field_options': task_field_options,
        'status_categories': [{'key': key, 'label': label} for key, (label, _) in STATUS_CATEGORIES.items()],
    }


def get_messages_config(project):
    nav_rows = _rows_by_key(ChatNavConfig, project)
    filter_rows = _rows_by_key(ChatSearchFilterConfig, project)
    panel_rows = _rows_by_key(ChatPanelConfig, project)

    nav_items = []
    for index, (key, default_label) in enumerate(MESSAGES_SURFACES['nav_rail']):
        row = nav_rows.get(key)

        nav_items.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
            'enabled': row.enabled if row else True,
            'order': row.order if row else index,
        })
    nav_items.sort(key=lambda item: item['order'])

    search_filters = []
    for index, (key, default_label) in enumerate(MESSAGES_SURFACES['filter']):
        row = filter_rows.get(key)
        search_filters.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
            'enabled': row.enabled if row else True,
            'order': row.order if row else index,
        })
    search_filters.sort(key=lambda item: item['order'])

    panels = []
    for key, default_label in MESSAGES_SURFACES['panel'] + MESSAGES_SURFACES['section']:
        row = panel_rows.get(key)
        panels.append({
            'key': key,
            'default_label': default_label,
            'enabled': row.enabled if row else True,
        })

    return {
        'nav_items': nav_items,
        'search_filters': search_filters,
        'panels': panels,
    }


def seed_task_config(project):
    if project.organization_id is None:
        return
    clear_config_cache(project)
    scope = {'organization_id': project.organization_id, 'project_id': project.id}
    TaskTypeConfig.objects.bulk_create([
        TaskTypeConfig(**scope, key=key, label=label, order=index)
        for index, (key, label) in enumerate(Task._meta.get_field('type').choices)
    ], ignore_conflicts=True)
    TaskStatusConfig.objects.bulk_create([
        TaskStatusConfig(**scope, key=key, label=label, category=DEFAULT_STATUS_CATEGORIES[key])
        for key, label in Task.Status.choices
    ], ignore_conflicts=True)
    TaskPriorityConfig.objects.bulk_create([
        TaskPriorityConfig(**scope, key=key, label=label) for key, label in Task.Priority.choices
    ], ignore_conflicts=True)


def get_task_status_categories(project):
    rows = _rows_by_key(TaskStatusConfig, project)
    return {
        key: (rows[key].category if key in rows and rows[key].category else default)
        for key, default in DEFAULT_STATUS_CATEGORIES.items()
    }


def is_task_type_enabled(project, key):
    return not _project_rows(TaskTypeConfig, project).filter(key=key, enabled=False).exists()


def get_enabled_task_types(project):
    return [
        {'value': item['key'], 'label': item['label'] or item['default_label']}
        for item in get_task_config(project)['task_types']
        if item['enabled']
    ]


def _save_rows(model, project, items, lookup_fields):
    for item in items:
        model.objects.update_or_create(
            organization_id=project.organization_id,
            project_id=project.id,
            **{field: item[field] for field in lookup_fields},
            defaults={
                field: (None if value == '' else value)
                for field, value in item.items()
                if field not in lookup_fields
            },
        )


@transaction.atomic
def save_task_config(project, data):
    clear_config_cache(project)
    _save_rows(TaskTypeConfig, project, data.get('task_types', []), ['key'])
    _save_rows(TaskStatusConfig, project, data.get('task_statuses', []), ['key'])
    _save_rows(TaskPriorityConfig, project, data.get('task_priorities', []), ['key'])
    _save_rows(
        TaskFieldOptionConfig,
        project,
        data.get('task_field_options', []),
        ['task_type', 'field', 'value'],
    )


def get_calendar_config(project):
    rows = _rows_by_key(CalendarRecurrenceFrequencyConfig, project)
    frequencies = []
    for index, (key, default_label) in enumerate(RecurrenceRule.FREQUENCY_CHOICES):
        row = rows.get(key)
        frequencies.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
            'enabled': row.enabled if row else True,
            'order': row.order if row else index,
        })
    frequencies.sort(key=lambda item: item['order'])
    return {'recurrence_frequencies': frequencies}


def is_recurrence_frequency_enabled(project, key):
    return not _project_rows(CalendarRecurrenceFrequencyConfig, project).filter(key=key, enabled=False).exists()


@transaction.atomic
def save_calendar_config(project, data):
    clear_config_cache(project)
    _save_rows(CalendarRecurrenceFrequencyConfig, project, data.get('recurrence_frequencies', []), ['key'])


def is_meeting_type_enabled(project, key):
    return not _project_rows(MeetingTypeConfig, project).filter(key=key, enabled=False).exists()


def get_meeting_config(project):
    rows = _rows_by_key(MeetingTypeConfig, project)
    meeting_types = []
    for index, (key, default_label) in enumerate(MeetingTypeDefinition.SYSTEM_TYPES):
        row = rows.get(key)
        meeting_types.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
            'enabled': row.enabled if row else True,
            'order': row.order if row else index,
        })
    meeting_types.sort(key=lambda item: item['order'])

    status_rows = _rows_by_key(MeetingStatusConfig, project)
    meeting_statuses = []
    for key, default_label in Meeting.STATUS_CHOICES:
        row = status_rows.get(key)
        meeting_statuses.append({
            'key': key,
            'default_label': default_label,
            'label': row.label if row else None,
        })
    return {'meeting_types': meeting_types, 'meeting_statuses': meeting_statuses}


def resolve_meeting_type_key(project, label):
    """Built-in meeting type key for a label, matching its default name or the project's renamed one."""
    text = (label or '').strip().lower()
    if not text:
        return None
    for item in get_meeting_config(project)['meeting_types']:
        names = {item['key'], item['default_label'].lower()}
        if item['label']:
            names.add(item['label'].strip().lower())
        if text in names or slugify(text) == item['key']:
            return item['key']
    return None


def get_enabled_meeting_types(project):
    system_keys = dict(MeetingTypeDefinition.SYSTEM_TYPES)
    enabled = [
        {'slug': item['key'], 'label': item['label'] or item['default_label']}
        for item in get_meeting_config(project)['meeting_types']
        if item['enabled']
    ]
    custom = (
        MeetingTypeDefinition.objects.filter(project=project)
        .exclude(slug__in=system_keys)
        .order_by('label')
        .values('slug', 'label')
    )
    return enabled + list(custom)


@transaction.atomic
def save_meeting_config(project, data):
    clear_config_cache(project)
    _save_rows(MeetingTypeConfig, project, data.get('meeting_types', []), ['key'])
    _save_rows(MeetingStatusConfig, project, data.get('meeting_statuses', []), ['key'])


@transaction.atomic
def save_messages_config(project, data):
    clear_config_cache(project)
    _save_rows(ChatNavConfig, project, data.get('nav_items', []), ['key'])
    _save_rows(ChatSearchFilterConfig, project, data.get('search_filters', []), ['key'])
    _save_rows(ChatPanelConfig, project, data.get('panels', []), ['key'])


def get_system_config(project, cached=False):
    if not cached:
        return {
            'task': get_task_config(project),
            'calendar': get_calendar_config(project),
            'meeting': get_meeting_config(project),
            'messages': get_messages_config(project),
            **{module: get_option_config(project, module) for module in MODULE_OPTION_FIELDS},
        }
    key = _config_cache_key(project)
    config = cache.get(key)
    if config is None:
        config = get_system_config(project)
        cache.set(key, config, CONFIG_CACHE_TTL)
    return config


AUDIT_ATTRIBUTES = ('label', 'short_label', 'color', 'enabled', 'order', 'category')
ITEM_KEYS = ('key', 'task_type', 'field', 'value')


def _flatten_config(config, path=()):
    items = {}
    for name, value in config.items():
        if isinstance(value, dict):
            items.update(_flatten_config(value, (*path, name)))
        elif isinstance(value, list):
            for item in value:
                key = ' · '.join((*path, name, *(str(item[field]) for field in ITEM_KEYS if field in item)))
                fields = item.get('editable', AUDIT_ATTRIBUTES)
                items[key] = {field: item[field] for field in AUDIT_ATTRIBUTES if field in item and field in fields}
    return items


def config_changes(before, after):
    before, after = _flatten_config(before), _flatten_config(after)
    old, new = {}, {}
    for key, values in after.items():
        previous = before.get(key, {})
        changed = {field: value for field, value in values.items() if previous.get(field) != value}
        if changed:
            new[key] = changed
            if key in before:
                old[key] = {field: previous.get(field) for field in changed}
    return old, new


def get_option_config(project, module):
    rows = {
        (row.field, row.value): row
        for row in _project_rows(OptionConfig, project).filter(module=module)
    }
    options = []
    for field, option in MODULE_OPTION_FIELDS[module].items():
        items = []
        for index, (value, default_label) in enumerate(option.option_choices):
            row = rows.get((field, value))
            items.append({
                'field': field,
                'value': value,
                'default_label': default_label,
                'label': row.label if row else None,
                'color': row.color if row else None,
                'enabled': row.enabled if row else True,
                'order': row.order if row else index,
                'is_default': value == option.default_value,
                'editable': list(option.editable),
            })
        options.extend(sorted(items, key=lambda item: item['order']))
    return {'options': options}


def ensure_options_enabled(instance, update_fields=None):
    for module, fields in MODULE_OPTION_FIELDS.items():
        for key, option in fields.items():
            if option.model is None or not isinstance(instance, option.model):
                continue
            if update_fields is not None and option.field not in update_fields:
                continue
            value = getattr(instance, option.field)
            previous = getattr(instance, '_loaded_values', {}).get(option.field)
            values = value if isinstance(value, list) else [value]
            previous = previous if isinstance(previous, list) else [previous]
            added = [item for item in values if item not in (None, '', option.default_value, *previous)]
            if not added:
                continue
            if _project_rows(OptionConfig, attrgetter(option.project)(instance)).filter(
                module=module, field=key, value__in=added, enabled=False
            ).exists():
                raise serializers.ValidationError({option.field: 'This option is disabled for this project.'})


def clean_options(module, items):
    fields = MODULE_OPTION_FIELDS[module]
    cleaned = []
    for item in items:
        option = fields.get(item['field'])
        choices = dict(option.option_choices) if option else {}
        if item['value'] not in choices:
            raise serializers.ValidationError(f"Unknown option {item['field']}.{item['value']}.")
        row = {key: value for key, value in item.items() if key in ('field', 'value', *option.editable)}
        if row.get('enabled') is False and item['value'] == option.default_value:
            raise serializers.ValidationError(f"{choices[item['value']]} is the default and cannot be disabled.")
        cleaned.append(row)
    return cleaned


@transaction.atomic
def save_option_config(project, module, items):
    clear_config_cache(project)
    _project_rows(OptionConfig, project).filter(module=module).delete()
    _save_rows(OptionConfig, project, [{**item, 'module': module} for item in items], ['module', 'field', 'value'])


@transaction.atomic
def save_system_config(project, data):
    if 'task' in data:
        save_task_config(project, data['task'])
    if 'calendar' in data:
        save_calendar_config(project, data['calendar'])
    if 'meeting' in data:
        save_meeting_config(project, data['meeting'])
    if 'messages' in data:
        save_messages_config(project, data['messages'])
    for module in MODULE_OPTION_FIELDS:
        if module in data:
            save_option_config(project, module, data[module]['options'])
