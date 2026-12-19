namespace DecisionService.Decisions.History;

public interface IDecisionHistoryOperations
{
    Task<IReadOnlyList<DecisionHistoryItemDto>> ListHistoryAsync(int decisionId, int projectId, CancellationToken ct);
}

public sealed class DecisionHistoryService(
    TenantConnectionFactory connections, PostgresDecisionHistoryRepository repository) : IDecisionHistoryOperations
{
    public async Task<IReadOnlyList<DecisionHistoryItemDto>> ListHistoryAsync(int decisionId, int projectId, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        return await repository.ListHistoryAsync(session, decisionId, projectId, ct);
    }
}
