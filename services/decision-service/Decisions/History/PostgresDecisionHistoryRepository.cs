using System.Text;

namespace DecisionService.Decisions.History;

public record DecisionHistoryRow
{
    public long Id { get; init; }
    public DecisionStatus FromStatus { get; init; }
    public DecisionStatus ToStatus { get; init; }
    public int? ActorId { get; init; }
    public string? FirstName { get; init; }
    public string? LastName { get; init; }
    public string? Username { get; init; }
    public DateTime Timestamp { get; init; }
}

public class PostgresDecisionHistoryRepository(DapperService dapper)
{
    internal async Task<bool> DecisionBelongsToProjectAsync(int decisionId, int projectId)
    {
        var sql = new StringBuilder(
            """
            SELECT EXISTS (
                SELECT 1 FROM decisions WHERE id = @decision_id AND project_id = @project_id
            )
            """);

        var parameters = dapper.CreateParameters();
        parameters.Add("decision_id", decisionId);
        parameters.Add("project_id", projectId);

        return (await dapper.QueryAsync<bool>(sql.ToString(), parameters)).Single();
    }

    internal Task<IEnumerable<DecisionHistoryRow>> ListHistoryAsync(int decisionId)
    {
        // Users live in public, not in the tenant schema the session's search_path points at.
        var sql = new StringBuilder(
            """
            SELECT
                t.id,
                t.from_status AS FromStatus,
                t.to_status AS ToStatus,
                t.triggered_by_id AS ActorId,
                u.first_name AS FirstName,
                u.last_name AS LastName,
                u.username,
                t."timestamp"
            FROM decision_state_transitions t
            LEFT JOIN public.core_customuser u ON u.id = t.triggered_by_id
            WHERE t.decision_id = @decision_id
            ORDER BY t.id DESC
            """);

        var parameters = dapper.CreateParameters();
        parameters.Add("decision_id", decisionId);

        return dapper.QueryAsync<DecisionHistoryRow>(sql.ToString(), parameters);
    }
}
