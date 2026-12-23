from django.db import models

from core.models import Organization, Project


def project_field():
    return models.ForeignKey(Project, on_delete=models.DO_NOTHING, db_constraint=False, related_name='+')


class TaskTypeConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=50)
    label = models.CharField(max_length=100, null=True, blank=True)
    short_label = models.CharField(max_length=30, null=True, blank=True)
    color = models.CharField(max_length=7, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."task_type'
        constraints = [
            models.UniqueConstraint(fields=['organization', 'project', 'key'], name='uniq_config_task_type_project_key'),
        ]


class MeetingTypeConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=80)
    label = models.CharField(max_length=100, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."meeting_type'
        constraints = [
            models.UniqueConstraint(fields=['organization', 'project', 'key'], name='uniq_config_meeting_type_project_key'),
        ]


class MeetingStatusConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=32)
    label = models.CharField(max_length=100, null=True, blank=True)

    class Meta:
        db_table = 'config"."meeting_status'
        constraints = [
            models.UniqueConstraint(fields=['organization', 'project', 'key'], name='uniq_config_meeting_status_project_key'),
        ]


class TaskStatusConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=20)
    label = models.CharField(max_length=100, null=True, blank=True)
    category = models.CharField(max_length=20, null=True, blank=True)

    class Meta:
        db_table = 'config"."task_status'
        constraints = [
            models.UniqueConstraint(fields=['organization', 'project', 'key'], name='uniq_config_task_status_project_key'),
        ]


class TaskPriorityConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=20)
    label = models.CharField(max_length=100, null=True, blank=True)

    class Meta:
        db_table = 'config"."task_priority'
        constraints = [
            models.UniqueConstraint(fields=['organization', 'project', 'key'], name='uniq_config_task_priority_project_key'),
        ]


class TaskFieldOptionConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    task_type = models.CharField(max_length=50)
    field = models.CharField(max_length=100)
    value = models.CharField(max_length=100)
    label = models.CharField(max_length=100, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."task_field_option'
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'task_type', 'field', 'value'],
                name='uniq_config_task_field_option',
            ),
        ]


class CalendarRecurrenceFrequencyConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=10)
    label = models.CharField(max_length=100, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."calendar_recurrence_frequency'
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'key'],
                name='uniq_config_calendar_recurrence_frequency_project_key',
            ),
        ]


class OptionConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    module = models.CharField(max_length=50)
    field = models.CharField(max_length=50)
    value = models.CharField(max_length=100)
    label = models.CharField(max_length=100, null=True, blank=True)
    color = models.CharField(max_length=7, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."option'
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'module', 'field', 'value'],
                name='uniq_config_option',
            ),
        ]

class ChatNavConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=50)
    label = models.CharField(max_length=100, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."chat_nav'
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'key'],
                name='uniq_config_chat_nav_project_key',
            ),
        ]

class ChatSearchFilterConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=50)
    label = models.CharField(max_length=100, null=True, blank=True)
    enabled = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = 'config"."chat_search_filter'
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'key'],
                name='uniq_config_chat_search_filter_project_key',
            ),
        ]

class ChatPanelConfig(models.Model):
    organization = models.ForeignKey(Organization, on_delete=models.CASCADE)
    project = project_field()
    key = models.CharField(max_length=50)
    enabled = models.BooleanField(default=True)

    class Meta:
        db_table = 'config"."chat_panel'
        constraints = [
            models.UniqueConstraint(
                fields=['organization', 'project', 'key'],
                name='uniq_config_chat_panel_project_key',
            ),
        ]
