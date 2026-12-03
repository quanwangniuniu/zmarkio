using Npgsql;
using NpgsqlTypes;

namespace DecisionService.Decisions;

internal static class DecisionListAndExportSql
{
    internal const string SelectedOptionJoinSql = """
        LEFT JOIN LATERAL (
            SELECT o.text
            FROM decision_options o
            WHERE o.decision_id = d.id AND o.is_selected = true AND o.is_deleted = false
            ORDER BY o."order", o.created_at
            LIMIT 1
        ) selected_option ON true
        """;

    internal const string DecisionFiltersAndOrderSql = """
        WHERE d.is_deleted = false
          AND (@project_id IS NULL OR d.project_id = @project_id)
          AND (@status IS NULL OR d.status = @status)
          AND (@risk_level IS NULL OR d.risk_level = @risk_level)
          AND (@committed_from IS NULL OR d.committed_at >= @committed_from)
          AND (@committed_to IS NULL OR d.committed_at < @committed_to)
        ORDER BY d.updated_at DESC, d.id DESC
        """;

    internal static void BindDecisionFilters(
        NpgsqlCommand command,
        int? projectId,
        DecisionFilters filters)
    {
        command.Parameters.AddWithValue(
            "project_id", NpgsqlDbType.Integer, (object?)projectId ?? DBNull.Value);
        command.Parameters.AddWithValue(
            "status", NpgsqlDbType.Text, (object?)filters.Status?.ToString() ?? DBNull.Value);
        command.Parameters.AddWithValue(
            "risk_level", NpgsqlDbType.Text, (object?)filters.RiskLevel?.ToString() ?? DBNull.Value);
        command.Parameters.AddWithValue(
            "committed_from", NpgsqlDbType.TimestampTz,
            (object?)filters.CommittedFrom?.ToUniversalTime() ?? DBNull.Value);
        command.Parameters.AddWithValue(
            "committed_to", NpgsqlDbType.TimestampTz,
            (object?)filters.CommittedTo?.ToUniversalTime() ?? DBNull.Value);
    }
}