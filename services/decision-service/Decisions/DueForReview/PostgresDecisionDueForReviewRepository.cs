using Dapper;
using static DecisionService.Decisions.PostgresDecisionRepository;

namespace DecisionService.Decisions.DueForReview;

internal static class PostgresDecisionDueForReviewRepository
{
    internal static async Task<DecisionDueForReviewResponse> ListAsync(
        TenantConnectionFactory connections, int projectId, DateTimeOffset asOf, int pageSize, string? pageToken, CancellationToken ct)
    {
        var (cursor, offset, size) = DecisionDueForReviewValidator.ValidatePage(pageSize, pageToken);
        await using var session = await connections.OpenAsync(ct);
        const string sql = """
            WITH eligible AS (
                SELECT d.id, d.planned_decision_date, p.name AS project_name
                FROM decisions d
                INNER JOIN core_project p ON p.id = d.project_id
                WHERE d.project_id = @projectId AND NOT d.is_deleted AND d.status = @status
                  AND d.planned_decision_date <= @asOf
                  AND NOT EXISTS (
                      SELECT 1 FROM decision_reviews r WHERE r.decision_id = d.id AND NOT r.is_deleted
                  )
            ), page AS (
                SELECT * FROM eligible
                WHERE @afterDate::timestamptz IS NULL OR (planned_decision_date, id) > (@afterDate, @afterId)
                ORDER BY planned_decision_date, id
                LIMIT @limit OFFSET @offset
            )
            SELECT totals.total, d.id AS Id, d.slug AS Slug, d.project_seq AS ProjectSeq,
                d.status AS Status, d.title AS Title, d.context_summary AS ContextSummary,
                (SELECT o.text FROM decision_options o
                 WHERE o.decision_id = d.id AND o.is_selected AND NOT o.is_deleted
                 ORDER BY o."order", o.created_at LIMIT 1) AS SelectedOptionText,
                d.risk_level AS RiskLevel, d.confidence AS Confidence, d.created_at AS CreatedAt,
                d.author_id AS AuthorId, d.committed_at AS CommittedAt,
                d.project_id AS ProjectId, page.project_name AS ProjectName, d.topic AS Topic,
                d.created_by_agent AS CreatedByAgent, d.agent_session_id AS AgentSessionId,
                false AS HasReviews, page.planned_decision_date AS PlannedDecisionDate
            FROM page INNER JOIN decisions d ON d.id = page.id
            -- Keep the total even when the cursor is past the last eligible row.
            RIGHT JOIN (SELECT count(*) AS total FROM eligible) totals ON true
            ORDER BY page.planned_decision_date, page.id
            """;
        var parameters = new
        {
            projectId, status = DecisionStatus.COMMITTED.ToString(), asOf = asOf.ToUniversalTime(),
            afterDate = cursor?.CreatedAt, afterId = cursor?.Id ?? 0, limit = size + 1, offset
        };
        var totalCount = 0;
        var rows = await session.Connection.QueryAsync<long, DecisionListRow, DateTime?, DecisionDueForReviewItemDto?>(
            new CommandDefinition(sql, parameters, session.Transaction, cancellationToken: ct),
            (total, row, date) =>
            {
                totalCount = checked((int)total);
                if (row is null) return null;
                var planned = new DateTimeOffset(date!.Value, TimeSpan.Zero);
                return new DecisionDueForReviewItemDto(ToSummary(row), planned,
                    DecisionDueForReviewItemDto.CalculateDaysOverdue(asOf, planned));
            }, splitOn: "Id,PlannedDecisionDate");
        return DecisionDueForReviewResponse.FromPage(rows.OfType<DecisionDueForReviewItemDto>().ToList(), totalCount, size);
    }
}
