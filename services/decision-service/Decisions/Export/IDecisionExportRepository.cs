namespace DecisionService.Decisions;

public interface IDecisionExportRepository
{
    IAsyncEnumerable<DecisionExportRow> ExportAsync(
        int projectId,
        DecisionFilters filters,
        CancellationToken ct);
}