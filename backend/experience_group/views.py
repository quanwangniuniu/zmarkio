from uuid import uuid4

from django.core.files.storage import default_storage
from django.db.models import Q
from core.models import Project
from csm.services.routing_rules import project_organization_id
from rest_framework import viewsets, status
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated
from rest_framework.exceptions import ValidationError, NotFound
from django.core.exceptions import ValidationError as DjangoValidationError
from django_fsm import TransitionNotAllowed

from core.permissions import IsProjectMember
from core.viewset_mixins import ProjectScopedViewSetMixin
from core.slug_mixins import SlugLookupViewSetMixin

from csm.models import TicketForm
from csm.serializers import TicketFormFieldSerializer
from csm.services import (
    resolve_form_for_experience_group,
    TicketFormNotConfigured,
    parse_multipart_submission,
    validate_submission,
    create_ticket_from_submission,
    get_form_options,
)

from .models import ExperienceGroup
from .serializers import ExperienceGroupSerializer, ExperienceGroupListSerializer, ExperienceGroupLogoUploadSerializer


class ExperienceGroupViewSet(SlugLookupViewSetMixin, ProjectScopedViewSetMixin, viewsets.ModelViewSet):
    # Slug-only lookups; numeric path segments return 404.
    queryset = ExperienceGroup.objects.all()
    serializer_class = ExperienceGroupSerializer
    permission_classes = [IsAuthenticated, IsProjectMember]

    def _project_scope(self):
        project_id = self.get_required_project_id()
        try:
            return project_id, project_organization_id(project_id)
        except DjangoValidationError as exc:
            raise ValidationError(exc.message_dict)

    def get_serializer_context(self):
        context = super().get_serializer_context()
        if self.action in ('list', 'create'):
            project_id, organization_id = self._project_scope()
            context['project_id'] = project_id
            context['organization_id'] = organization_id
        return context

    def get_serializer_class(self):
        if self.action == 'list':
            return ExperienceGroupListSerializer
        return ExperienceGroupSerializer

    def get_queryset(self):
        if self.action == 'list':
            project_id, organization_id = self._project_scope()
            return ExperienceGroup.objects.filter(
                organization_id=organization_id,
                project_id=project_id
            )

        scope = Q(pk__in=[])
        for project_id, organization_id in Project.objects.filter(
            pk__in=self._accessible_project_ids(),
            organization_id__isnull=False,
        ).values_list('id', 'organization_id'):
            scope |= Q(
                organization_id=organization_id,
                project_id=project_id,
            )

        return ExperienceGroup.objects.filter(scope)

    def perform_create(self, serializer):
        project_id, organization_id = self._project_scope()
        serializer.save(
            created_by=self.request.user,
            project_id=project_id,
            organization_id=organization_id,
        )

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()

        if instance.published_at is not None:
            serializer = self.get_serializer(instance, data=request.data, partial=partial)
            serializer.is_valid(raise_exception=True)

            allowed_fields = ['name', 'description', 'branding']
            changes = {k: serializer.validated_data[k] for k in allowed_fields if k in serializer.validated_data}

            instance.draft_snapshot = {
                **(instance.draft_snapshot or {}),
                **changes,
            }

            if instance.status == ExperienceGroup.PublishStatus.PUBLISHED:
                instance.revert_to_draft()

            instance.save()
            return Response(self.get_serializer(instance).data)


        # Never-published group: save edits directly to main fields.
        instance.draft_snapshot = None
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        self.perform_update(serializer)

        if getattr(instance, '_prefetched_objects_cache', None):
            instance._prefetched_objects_cache = {}

        return Response(serializer.data)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()

        customer_count = instance.customers.count()
        if customer_count > 0:
            return Response(
                {
                    'detail': (
                        f'Cannot delete: {customer_count} customer(s) are assigned to this group. '
                        'Reassign them first.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        instance.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['post'])
    def publish(self, request, pk=None):
        instance = self.get_object()

        if instance.draft_snapshot:
            snapshot = instance.draft_snapshot
            allowed_fields = ['name', 'description', 'branding']
            for field in allowed_fields:
                if field in snapshot:
                    setattr(instance, field, snapshot[field])
            instance.draft_snapshot = None

        try:
            instance.publish()
        except TransitionNotAllowed:
            return Response(
                {'detail': 'This group cannot be published in its current state.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        instance.save()
        serializer = self.get_serializer(instance)
        return Response(serializer.data)

    @action(detail=True, methods=['get'])
    def preview(self, request, pk=None):
        instance = self.get_object()

        preview_data = ExperienceGroupSerializer(instance).data

        if instance.draft_snapshot:
            for key, value in instance.draft_snapshot.items():
                if key in preview_data:
                    preview_data[key] = value

        preview_data['is_preview'] = True
        return Response(preview_data)

    @action(detail=True, methods=['post'], url_path='upload-logo')
    def upload_logo(self, request, pk=None):
        group = self.get_object()

        serializer = ExperienceGroupLogoUploadSerializer(
            data=request.data
        )
        serializer.is_valid(raise_exception=True)

        logo = serializer.validated_data['logo']

        extensions = {
            'JPEG': 'jpg',
            'PNG': 'png',
            'WEBP': 'webp',
        }
        extension = extensions[logo.image.format]

        filename = (
            f'experience_group_logos/{group.pk}/'
            f'{uuid4().hex}.{extension}'
        )

        logo.seek(0)
        storage_path = default_storage.save(filename, logo)

        return Response(
            {'logo_url': default_storage.url(storage_path)},
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['get'], url_path='request-form')
    def request_form(self, request, pk=None):
        """GET /api/experience-groups/{id}/request-form/ — resolved schema + options."""
        eg = self.get_object()
        try:
            form = resolve_form_for_experience_group(eg.id)
        except TicketFormNotConfigured as exc:
            raise NotFound(detail=str(exc))

        form = (
            TicketForm.objects.filter(pk=form.pk)
            .prefetch_related('fields')
            .first()
        )
        return Response({
            'form_id': form.id,
            'form_name': form.name,
            'form_description': form.description,
            'experience_group_id': eg.id,
            'fields': TicketFormFieldSerializer(form.fields.all(), many=True).data,
            'options': get_form_options(eg.project_id),
        })

    @action(detail=True, methods=['post'], url_path='submit-request')
    def submit_request(self, request, pk=None):
        """POST /api/experience-groups/{id}/submit-request/ — preview ticket create."""
        eg = self.get_object()
        try:
            form = resolve_form_for_experience_group(eg.id)
        except TicketFormNotConfigured as exc:
            raise NotFound(detail=str(exc))

        form = TicketForm.objects.filter(pk=form.pk).prefetch_related('fields').first()

        try:
            answers, files_by_field = parse_multipart_submission(request, form)
            cleaned = validate_submission(form, answers, files_by_field, eg.project_id)
            ticket, submission = create_ticket_from_submission(
                form=form,
                experience_group=eg,
                submitted_by=request.user,
                cleaned_data=cleaned,
                files_by_field=files_by_field,
            )
        except DjangoValidationError as exc:
            detail = exc.message_dict if hasattr(exc, 'message_dict') else exc.messages
            raise ValidationError(detail)

        return Response(
            {'ticket_id': ticket.id, 'submission_id': submission.id},
            status=status.HTTP_201_CREATED,
        )
