import re

from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.validators import URLValidator
from django.core.files.storage import default_storage
from rest_framework import serializers

from .models import ExperienceGroup

class ExperienceGroupLogoUploadSerializer(serializers.Serializer):
    logo = serializers.ImageField()

    def validate_logo(self, value):
        max_size = 5 * 1024 * 1024

        if value.size > max_size:
            raise serializers.ValidationError(
                'Logo file size must not exceed 5MB.'
            )

        if value.image.format not in {'JPEG', 'PNG', 'WEBP'}:
            raise serializers.ValidationError(
                'Only JPEG, PNG and WebP images are allowed.'
            )

        return value


class ExperienceGroupSerializer(serializers.ModelSerializer):
    customer_count = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = ExperienceGroup
        fields = [
            'id',
            'slug',
            'name',
            'description',
            'branding',
            'status',
            'draft_snapshot',
            'created_by',
            'created_at',
            'updated_at',
            'published_at',
            'customer_count',
        ]
        read_only_fields = [
            'id',
            'slug',
            'status',
            'draft_snapshot',
            'created_by',
            'created_at',
            'updated_at',
            'published_at',
            'customer_count',
        ]

    def get_customer_count(self, obj):
        return obj.customers.count()

    def _project_id(self):
        if self.instance and self.instance.project_id:
            return self.instance.project_id
        return self.context.get('project_id')

    def _organization_id(self):
        if self.instance is not None:
            return self.instance.organization_id
        return self.context.get('organization_id')

    def validate_name(self, value):
        project_id = self._project_id()
        organization_id = self._organization_id()

        if project_id is None or organization_id is None:
            raise serializers.ValidationError(
                'A valid organisation and project are required.'
            )

        qs = ExperienceGroup.objects.filter(
            name__iexact=value,
            organization_id=organization_id,
            project_id=project_id,
        )

        if self.instance:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError(
                'A group with this name already exists in this project.'
            )
        return value

    def validate_branding(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError(
                'Branding must be an object.'
            )

        allowed_fields = {
            'logo_url',
            'primary_color',
            'welcome_headline',
            'welcome_subtext',
            'footer_links',
        }

        unknown_fields = set(value) - allowed_fields
        if unknown_fields:
            raise serializers.ValidationError(
                f"Unsupported branding fields: {', '.join(sorted(unknown_fields))}."
            )

        for field in (
            'logo_url',
            'primary_color',
            'welcome_headline',
            'welcome_subtext',
        ):
            if field in value and not isinstance(value[field], str):
                raise serializers.ValidationError({
                    field: 'Must be a string.'
                })

        if 'primary_color' in value:
            if not re.fullmatch(r'#[0-9a-fA-F]{6}', value['primary_color']):
                raise serializers.ValidationError({
                    'primary_color': 'Must be a valid hexadecimal colour.'
                })

        if 'footer_links' in value:
            links = value['footer_links']

            if not isinstance(links, list):
                raise serializers.ValidationError({
                    'footer_links': 'Must be a list.'
                })

            validate_url = URLValidator(schemes=['http', 'https'])

            for link in links:
                if not isinstance(link, dict) or set(link) != {'label', 'url'}:
                    raise serializers.ValidationError({
                        'footer_links': 'Each link must contain a label and URL.'
                    })

                if not isinstance(link['label'], str) or not link['label'].strip():
                    raise serializers.ValidationError({
                        'footer_links': 'Each link must have a non-empty label.'
                    })

                if not isinstance(link['url'], str):
                    raise serializers.ValidationError({
                        'footer_links': 'Each link must have a valid URL.'
                    })

                try:
                    validate_url(link['url'])
                except DjangoValidationError:
                    raise serializers.ValidationError({
                        'footer_links': 'Each link must have a valid HTTP or HTTPS URL.'
                    })

        logo_url = value.get('logo_url')

        if logo_url:
            if self.instance is None:
                raise serializers.ValidationError({
                    'logo_url': 'Create the experience group before uploading a logo.'
                })

            filename = logo_url.rsplit('/', 1)[-1]

            if not re.fullmatch(
                r'[0-9a-f]{32}\.(jpg|png|webp)', filename
            ):
                raise serializers.ValidationError({
                    'logo_url': 'Invalid logo reference.'
                })

            storage_path = (
                f'experience_group_logos/{self.instance.pk}/{filename}'
            )

            current_branding = (self.instance.draft_snapshot or {}).get(
                'branding', self.instance.branding
            )

            if (
                logo_url != default_storage.url(storage_path)
                or (
                    logo_url != current_branding.get('logo_url')
                    and not default_storage.exists(storage_path)
                )
            ):
                raise serializers.ValidationError({
                    'logo_url': 'Invalid logo for this experience group.'
                })

        return value

class ExperienceGroupListSerializer(serializers.ModelSerializer):
    class Meta:
        model = ExperienceGroup
        fields = [
            'id',
            'slug',
            'name',
            'description',
            'status',
            'created_at',
            'updated_at',
        ]
