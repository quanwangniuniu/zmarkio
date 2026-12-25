using Npgsql;

namespace DecisionService.Decisions.History;

public interface IDecisionHistoryOperations
{
    Task<IEnumerable<DecisionHistoryItemDto>> ListHistoryAsync(int decisionId, int projectId);
}

public class DecisionHistoryService(
    PostgresDecisionHistoryRepository repository,
    DecisionHistoryValidator validator) : IDecisionHistoryOperations
{
    public async Task<IEnumerable<DecisionHistoryItemDto>> ListHistoryAsync(int decisionId, int projectId)
    {
        if (!validator.IsValid(decisionId, projectId))
        {
            return [];
        }
        try
        {
            return await repository.ListHistoryAsync(decisionId, projectId);
        }
        catch (NpgsqlException)
        {
            return [];
        }
    }
}
