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
        await validator.ValidateAsync(decisionId, projectId);
        var rows = await repository.ListHistoryAsync(decisionId);
        return rows.Select(row => new DecisionHistoryItemDto
        {
            Id = row.Id,
            FromStatus = row.FromStatus,
            ToStatus = row.ToStatus,
            ActorId = row.ActorId,
            ActorName = ActorName(row),
            Timestamp = row.Timestamp,
        });
    }

    // Prefer the full name; fall back to the username when both name parts are empty.
    private static string? ActorName(DecisionHistoryRow row)
    {
        var fullName = $"{row.FirstName} {row.LastName}".Trim();
        return fullName.Length > 0 ? fullName : row.Username;
    }
}
