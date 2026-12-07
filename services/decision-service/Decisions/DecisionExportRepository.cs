using System.Data;
using System.Runtime.CompilerServices;
using Npgsql;
using NpgsqlTypes;

namespace DecisionService.Decisions;

public interface IDecisionExportRepository
{
    IAsyncEnumerable<DecisionExportRow> ExportAsync(
        int projectId, DecisionFilters filters, CancellationToken ct);
}

public sealed class PostgresDecisionExportRepository(TenantConnectionFactory connections)
    : IDecisionExportRepository
{
    public async IAsyncEnumerable<DecisionExportRow> ExportAsync(
        int projectId,
        DecisionFilters filters,
        [EnumeratorCancellation] CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        using var command = session.Connection.CreateCommand();
        command.Transaction = session.Transaction;
        command.CommandText = $"""
            SELECT
                d.project_seq,
                d.title,
                d.status,
                d.risk_level,
                d.confidence,
                d.topic,
                selected_option.text AS selected_option_text,
                COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', author.first_name, author.last_name)), ''),
                    NULLIF(BTRIM(author.username), '')) AS author,
                COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', committer.first_name, committer.last_name)), ''),
                    NULLIF(BTRIM(committer.username), '')) AS committed_by,
                d.committed_at,
                COALESCE(NULLIF(BTRIM(CONCAT_WS(' ', approver.first_name, approver.last_name)), ''),
                    NULLIF(BTRIM(approver.username), '')) AS approved_by,
                d.approved_at,
                COALESCE(reviews.review_count, 0) AS review_count,
                reviews.latest_review_quality
            FROM decisions d
            LEFT JOIN public.core_customuser author ON author.id = d.author_id
            LEFT JOIN public.core_customuser committer ON committer.id = d.committed_by_id
            LEFT JOIN public.core_customuser approver ON approver.id = d.approved_by_id
            LEFT JOIN LATERAL (
                SELECT
                    COUNT(*) OVER () AS review_count,
                    COALESCE(r.quality, 'ACCEPTABLE') AS latest_review_quality
                FROM decision_reviews r
                WHERE r.decision_id = d.id AND r.is_deleted = false
                ORDER BY r.reviewed_at DESC, r.id DESC
                LIMIT 1
            ) reviews ON true
            LEFT JOIN LATERAL (
                SELECT o.text
                FROM decision_options o
                WHERE o.decision_id = d.id AND o.is_selected = true AND o.is_deleted = false
                ORDER BY o."order", o.created_at
                LIMIT 1
            ) selected_option ON true
            {DecisionFilterSql.WhereClause}
            ORDER BY d.updated_at DESC, d.id DESC
            """;

        DecisionFilterSql.Bind(command, projectId, filters);

        await using var reader = await command.ExecuteReaderAsync(CommandBehavior.SequentialAccess, ct);
        while (await reader.ReadAsync(ct))
        {
            yield return new DecisionExportRow(
                reader.GetInt32(reader.GetOrdinal("project_seq")),
                ReadText(reader, "title"),
                ParseStatus(reader.GetString(reader.GetOrdinal("status"))),
                ParseRisk(ReadText(reader, "risk_level")),
                ReadValue<int>(reader, "confidence"),
                NormalizeTopic(ReadText(reader, "topic")),
                ReadText(reader, "selected_option_text"),
                ReadText(reader, "author"),
                ReadText(reader, "committed_by"),
                ReadValue<DateTimeOffset>(reader, "committed_at"),
                ReadText(reader, "approved_by"),
                ReadValue<DateTimeOffset>(reader, "approved_at"),
                reader.GetInt64(reader.GetOrdinal("review_count")),
                ReadText(reader, "latest_review_quality"));
        }
    }

    private static string? ReadText(NpgsqlDataReader reader, string column)
    {
        var ordinal = reader.GetOrdinal(column);
        return reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
    }

    private static T? ReadValue<T>(NpgsqlDataReader reader, string column) where T : struct
    {
        var ordinal = reader.GetOrdinal(column);
        return reader.IsDBNull(ordinal) ? null : reader.GetFieldValue<T>(ordinal);
    }

    private static DecisionStatus ParseStatus(string value) =>
        Enum.TryParse<DecisionStatus>(value, ignoreCase: true, out var status)
            ? status
            : DecisionStatus.DRAFT;

    private static DecisionRiskLevel? ParseRisk(string? value) =>
        Enum.TryParse<DecisionRiskLevel>(value, ignoreCase: true, out var risk)
            ? risk
            : null;

    private static string NormalizeTopic(string? topic) =>
        string.IsNullOrWhiteSpace(topic) ? "other" : topic.Trim().ToLowerInvariant();
}
internal static class InMemoryDecisionExportRowMapper
{
    internal static DecisionExportRow FromSummary(
        DecisionSummaryDto summary, DateTimeOffset? approvedAt)
    {
        return new DecisionExportRow(
            summary.ProjectSeq,
            summary.Title,
            summary.Status,
            summary.RiskLevel,
            summary.ConfidenceScore,
            summary.Topic,
            summary.SelectedOptionText,
            Author: null,
            CommittedBy: null,
            CommittedAt: summary.CommittedAt,
            ApprovedBy: null,
            ApprovedAt: approvedAt,
            ReviewCount: null,
            LatestReviewQuality: null);
    }
}

internal static class DecisionFilterSql
{
    internal const string WhereClause = """
        WHERE d.is_deleted = false
          AND (@project_id IS NULL OR d.project_id = @project_id)
          AND (@status IS NULL OR d.status = @status)
          AND (@risk_level IS NULL OR d.risk_level = @risk_level)
          AND (@committed_from IS NULL OR d.committed_at >= @committed_from)
          AND (@committed_to IS NULL OR d.committed_at < @committed_to)
        """;

    internal static void Bind(NpgsqlCommand command, int? projectId, DecisionFilters filters)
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