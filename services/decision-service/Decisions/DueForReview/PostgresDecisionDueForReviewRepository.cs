using System.Data;
using Dapper;

namespace DecisionService.Decisions.DueForReview;

public sealed class PostgresDecisionDueForReviewRepository(TenantConnectionFactory connections)
{
    public async Task<DecisionDueForReviewResponse> ListAsync(
        int projectId, DateTimeOffset asOf, int pageSize, string? pageToken, CancellationToken ct)
    {
        var (cursor, offset, size) = DecisionListValidator.Validate(
            new DecisionListQuery(PageSize: pageSize, PageToken: pageToken));
        await using var session = await connections.OpenAsync(ct);
        const string sql = """
            WITH eligible AS (
                SELECT d.id, d.slug, d.project_seq, d.title, d.status, d.project_id,
                       d.risk_level, d.planned_decision_date
                FROM decisions d
                WHERE d.project_id = @projectId AND NOT d.is_deleted AND d.status = @status
                  AND d.planned_decision_date <= @asOf
                  AND NOT EXISTS (
                      SELECT 1 FROM decision_reviews r WHERE r.decision_id = d.id AND NOT r.is_deleted
                  )
            ), page AS (
                SELECT * FROM eligible
                WHERE @afterDate IS NULL OR (planned_decision_date, id) > (@afterDate, @afterId)
                ORDER BY planned_decision_date, id
                LIMIT @limit OFFSET @offset
            )
            SELECT totals.total, page.id AS Id, COALESCE(page.slug, CONCAT('decision-', page.id)) AS Slug,
                   page.project_seq AS ProjectSeq, page.title AS Title, page.status AS Status,
                   page.project_id AS ProjectId, page.risk_level AS RiskLevel,
                   page.planned_decision_date AS PlannedDecisionDate
            FROM page
            -- Keep the total even when the cursor is past the last eligible row.
            RIGHT JOIN (SELECT count(*) AS total FROM eligible) totals ON true
            ORDER BY page.planned_decision_date, page.id
            """;
        var parameters = new DynamicParameters();
        parameters.Add("projectId", projectId);
        parameters.Add("status", DecisionStatus.COMMITTED.ToString());
        parameters.Add("asOf", asOf.ToUniversalTime());
        parameters.Add("afterDate", cursor?.CreatedAt, DbType.DateTimeOffset);
        parameters.Add("afterId", cursor?.Id);
        parameters.Add("limit", size + 1);
        parameters.Add("offset", offset);

        long totalCount = 0;
        var rows = await session.Connection.QueryAsync<long, DecisionDueForReviewItemDto, string?, DateTime?, DecisionDueForReviewItemDto?>(
            new CommandDefinition(sql, parameters, session.Transaction, cancellationToken: ct),
            (total, item, riskLevel, date) =>
            {
                totalCount = total;
                if (item is null) return null;
                item.RiskLevel = Enum.TryParse<DecisionRiskLevel>(riskLevel, ignoreCase: true, out var risk) ? risk : null;
                item.PlannedDecisionDate = new DateTimeOffset(date!.Value, TimeSpan.Zero);
                item.DaysOverdue = DecisionDueForReviewItemDto.CalculateDaysOverdue(asOf, item.PlannedDecisionDate);
                return item;
            }, splitOn: "Id,RiskLevel,PlannedDecisionDate");

        var items = rows.AsList();
        // An empty page has one null item carrying only the total from the RIGHT JOIN.
        if (items is [null]) items.Clear();
        return DecisionDueForReviewResponse.FromPage(items!, checked((int)totalCount), size);
    }
}
