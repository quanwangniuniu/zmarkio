using System.Data;
using System.Runtime.CompilerServices;
using static DecisionService.Decisions.DecisionRowMapping;

namespace DecisionService.Decisions;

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
            COALESCE(
                NULLIF(BTRIM(CONCAT_WS(' ', author.first_name, author.last_name)), ''),
                NULLIF(BTRIM(author.username), '')
            ) AS author,
            COALESCE(
                NULLIF(BTRIM(CONCAT_WS(' ', committer.first_name, committer.last_name)), ''),
                NULLIF(BTRIM(committer.username), '')
            ) AS committed_by,
            d.committed_at,
            COALESCE(
                NULLIF(BTRIM(CONCAT_WS(' ', approver.first_name, approver.last_name)), ''),
                NULLIF(BTRIM(approver.username), '')
            ) AS approved_by,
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
        {DecisionListAndExportSql.SelectedOptionJoinSql}
        {DecisionListAndExportSql.DecisionFiltersAndOrderSql}
        """;

        DecisionListAndExportSql.BindDecisionFilters(command, projectId, filters);

        await using var reader = await command.ExecuteReaderAsync(CommandBehavior.SequentialAccess, ct);
        while (await reader.ReadAsync(ct))
        {
            yield return new DecisionExportRow(
                reader.GetInt32(reader.GetOrdinal("project_seq")),
                GetNullableString(reader, "title"),
                ParseStatus(reader.GetString(reader.GetOrdinal("status"))),
                ParseRisk(GetNullableString(reader, "risk_level")),
                GetNullableInt32(reader, "confidence"),
                NormalizeTopic(GetNullableString(reader, "topic")),
                GetNullableString(reader, "selected_option_text"),
                GetNullableString(reader, "author"),
                GetNullableString(reader, "committed_by"),
                GetDateTimeOffset(reader, "committed_at"),
                GetNullableString(reader, "approved_by"),
                GetDateTimeOffset(reader, "approved_at"),
                reader.GetInt64(reader.GetOrdinal("review_count")),
                GetNullableString(reader, "latest_review_quality")
            );
        }
    }
}