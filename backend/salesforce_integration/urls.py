from django.urls import path

from . import views

urlpatterns = [
    path("status/", views.SalesforceStatusView.as_view(), name="salesforce-status"),
    path("connect/", views.SalesforceConnectView.as_view(), name="salesforce-connect"),
    path("callback/", views.SalesforceCallbackView.as_view(), name="salesforce-callback"),
    path("disconnect/", views.SalesforceDisconnectView.as_view(), name="salesforce-disconnect"),
    path("fetch/", views.SalesforceFetchView.as_view(), name="salesforce-fetch"),
    path("records/", views.SalesforceRecordListView.as_view(), name="salesforce-records"),
    path("records/<int:pk>/", views.SalesforceOpportunityUpdateView.as_view(), name="salesforce-record-update"),
]
