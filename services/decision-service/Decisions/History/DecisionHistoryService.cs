namespace DecisionService.Decisions.History;

public interface IDecisionHistoryOperations
{
    Task<DecisionHistoryResponse> ListHistoryAsync(int decisionId, int pageSize, long? pageToken, CancellationToken ct);
}

public sealed class DecisionHistoryService(
    TenantConnectionFactory connections, PostgresDecisionHistoryRepository repository) : IDecisionHistoryOperations
{
    public async Task<DecisionHistoryResponse> ListHistoryAsync(int decisionId, int pageSize, long? pageToken, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        return await repository.ListHistoryAsync(session, decisionId, pageSize, pageToken, ct);
    }
}
