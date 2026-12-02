using Npgsql;

namespace DecisionService.Decisions;

internal static class DecisionRowMapping
{
    internal static string? GetNullableString(NpgsqlDataReader reader, string column)
    {
        var ordinal = reader.GetOrdinal(column);
        return reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
    }

    internal static int? GetNullableInt32(NpgsqlDataReader reader, string column)
    {
        var ordinal = reader.GetOrdinal(column);
        return reader.IsDBNull(ordinal) ? null : reader.GetInt32(ordinal);
    }

    internal static DateTimeOffset? GetDateTimeOffset(NpgsqlDataReader reader, string column)
    {
        var ordinal = reader.GetOrdinal(column);
        return reader.IsDBNull(ordinal) ? null : reader.GetFieldValue<DateTimeOffset>(ordinal);
    }

    internal static DecisionStatus ParseStatus(string value)
    {
        return Enum.TryParse<DecisionStatus>(value, ignoreCase: true, out var status)
            ? status
            : DecisionStatus.DRAFT;
    }

    internal static DecisionRiskLevel? ParseRisk(string? value)
    {
        return Enum.TryParse<DecisionRiskLevel>(value, ignoreCase: true, out var risk)
            ? risk
            : null;
    }

    internal static string NormalizeTopic(string? topic)
    {
        return string.IsNullOrWhiteSpace(topic) ? "other" : topic.Trim().ToLowerInvariant();
    }
}