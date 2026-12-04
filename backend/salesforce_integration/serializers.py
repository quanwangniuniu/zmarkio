from rest_framework import serializers

from .models import SalesforceRecord


class SalesforceRecordSerializer(serializers.ModelSerializer):
    class Meta:
        model = SalesforceRecord
        fields = ["id", "object_type", "salesforce_id", "name", "data", "system_modstamp", "updated_at"]


class OpportunityUpdateSerializer(serializers.Serializer):
    Name = serializers.CharField(max_length=120, required=False)
    StageName = serializers.CharField(max_length=255, required=False)
    Amount = serializers.FloatField(required=False, allow_null=True)
    CloseDate = serializers.DateField(required=False)

    def validate(self, attrs):
        if not attrs:
            raise serializers.ValidationError("No fields to update.")
        if "CloseDate" in attrs:
            attrs["CloseDate"] = attrs["CloseDate"].isoformat()
        return attrs
