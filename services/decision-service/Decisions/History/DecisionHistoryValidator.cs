namespace DecisionService.Decisions.History;

public class DecisionHistoryValidator(PostgresDecisionHistoryRepository repository)
{
    public async Task ValidateAsync(int decisionId, int projectId)
    {
        if (decisionId <= 0)
        {
            throw new DecisionValidationException("decision_id", "Decision id must be positive.");
        }
        if (projectId <= 0)
        {
            throw new DecisionValidationException("project_id", "Project id must be positive.");
        }
        if (!await repository.DecisionBelongsToProjectAsync(decisionId, projectId))
        {
            throw new DecisionValidationException("decision_id", "Decision does not belong to this project.");
        }
    }
}
