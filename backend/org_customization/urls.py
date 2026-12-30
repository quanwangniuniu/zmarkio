from django.urls import path

from .views import MeetingConfigView, OptionConfigView, SystemConfigView, TaskConfigView

urlpatterns = [
    path('task-config/', TaskConfigView.as_view(), name='org-customization-task-config'),
    path('meeting-config/', MeetingConfigView.as_view(), name='org-customization-meeting-config'),
    path('csm-config/', OptionConfigView.as_view(module='csm'), name='org-customization-csm-config'),
    path('decisions-config/', OptionConfigView.as_view(module='decisions'), name='org-customization-decisions-config'),
    path('campaigns-config/', OptionConfigView.as_view(module='campaigns'), name='org-customization-campaigns-config'),
    path('navigation-config/', OptionConfigView.as_view(module='navigation'), name='org-customization-navigation-config'),
    path('tasks-config/', OptionConfigView.as_view(module='tasks'), name='org-customization-tasks-config'),
    path('meetings-config/', OptionConfigView.as_view(module='meetings'), name='org-customization-meetings-config'),
    path('notifications-config/', OptionConfigView.as_view(module='notifications'), name='org-customization-notifications-config'),
    path('messages-config/', OptionConfigView.as_view(module='messages'), name='org-customization-messages-config'),
    path('system-config/', SystemConfigView.as_view(), name='org-customization-system-config'),
]
