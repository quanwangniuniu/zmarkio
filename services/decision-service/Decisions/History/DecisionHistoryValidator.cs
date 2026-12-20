namespace DecisionService.Decisions.History;

public sealed class DecisionHistoryValidator
{
    public bool IsValid(int decisionId, int projectId) => decisionId > 0 && projectId > 0;
}
