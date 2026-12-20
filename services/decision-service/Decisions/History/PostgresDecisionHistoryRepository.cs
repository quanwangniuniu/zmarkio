using Dapper;

namespace DecisionService.Decisions.History;

public sealed class PostgresDecisionHistoryRepository
{
    internal async Task<IReadOnlyList<DecisionHistoryItemDto>> ListHistoryAsync(
        TenantSession session, int decisionId, int projectId, CancellationToken ct)
    {
        var parameters = new DynamicParameters();
        parameters.Add("decision_id", decisionId);
        parameters.Add("project_id", projectId);

        // Users live in public, not in the tenant schema the session's search_path points at.
        var items = await session.Connection.QueryAsync<DecisionHistoryItemDto>(new CommandDefinition(
            """
            SELECT
                t.id AS Id,
                t.from_status AS FromStatus,
                t.to_status AS ToStatus,
                t.triggered_by_id::int AS ActorId,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.username) AS ActorName,
                t."timestamp" AS Timestamp
            FROM decision_state_transitions t
            INNER JOIN decisions d ON d.id = t.decision_id
            LEFT JOIN public.core_customuser u ON u.id = t.triggered_by_id
            WHERE t.decision_id = @decision_id
              AND d.project_id = @project_id
              AND d.is_deleted = false
              AND t.is_deleted = false
            ORDER BY t.id DESC
            """,
            parameters,
            session.Transaction,
            cancellationToken: ct
        ));

        return items.AsList();
    }
}
