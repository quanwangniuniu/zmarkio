from rest_framework import serializers

from .models import ExperienceGroup


class ExperienceGroupSerializer(serializers.ModelSerializer):
    customer_count = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = ExperienceGroup
        fields = [
            'id',
            'slug',
            'name',
            'description',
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
