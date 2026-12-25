using System.Text;

namespace DecisionService.Decisions.History;

public class PostgresDecisionHistoryRepository(DapperService dapper)
{
    internal Task<IEnumerable<DecisionHistoryItemDto>> ListHistoryAsync(int decisionId, int projectId)
    {
        // Users live in public, not in the tenant schema the session's search_path points at.
        var sql = new StringBuilder(
            """
            SELECT
                t.id,
                t.from_status AS FromStatus,
                t.to_status AS ToStatus,
                t.triggered_by_id AS ActorId,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.username) AS ActorName,
                t."timestamp"
            FROM decision_state_transitions t
            INNER JOIN decisions d ON d.id = t.decision_id
            LEFT JOIN public.core_customuser u ON u.id = t.triggered_by_id
            WHERE t.decision_id = @decision_id
              AND d.project_id = @project_id
              AND d.is_deleted = false
              AND t.is_deleted = false
            ORDER BY t.id DESC
            """);

        var parameters = dapper.CreateParameters();
        parameters.Add("decision_id", decisionId);
        parameters.Add("project_id", projectId);

        return dapper.QueryAsync<DecisionHistoryItemDto>(sql.ToString(), parameters);
    }
}
