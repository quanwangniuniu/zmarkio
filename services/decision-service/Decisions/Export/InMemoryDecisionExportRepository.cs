using System.Runtime.CompilerServices;

namespace DecisionService.Decisions;

public sealed class InMemoryDecisionExportRepository(
    InMemoryDecisionRepository repository,
    IDecisionUserDisplayNameLookup? nameLookup = null)
    : IDecisionExportRepository
{
    public async IAsyncEnumerable<DecisionExportRow> ExportAsync(
    int projectId,
    DecisionFilters filters,
    [EnumeratorCancellation] CancellationToken ct)
    {
        var decisions = repository.QueryDecisions(projectId, filters).ToArray();
        IReadOnlyDictionary<int, string> names = new Dictionary<int, string>();

        if (nameLookup is not null)
        {
            var userIds = decisions
                .SelectMany(decision => new int?[]
                {
            decision.CreatedBy,
            decision.CommittedBy,
            decision.ApprovedBy
                })
                .OfType<int>()
                .Distinct()
                .ToArray();

            names = await nameLookup.GetNamesAsync(userIds, ct);
        }

        string? FindName(int? userId) =>
            userId is int id ? names.GetValueOrDefault(id) : null;

        foreach (var decision in decisions)
        {
            ct.ThrowIfCancellationRequested();
            var summary = InMemoryDecisionRepository.ToSummary(decision);

            yield return new DecisionExportRow(
                ProjectSeq: summary.ProjectSeq,
                Title: summary.Title,
                Status: summary.Status,
                RiskLevel: summary.RiskLevel,
                Confidence: summary.ConfidenceScore,
                Topic: summary.Topic,
                SelectedOptionText: summary.SelectedOptionText,
                Author: FindName(decision.CreatedBy),
                CommittedBy: FindName(decision.CommittedBy),
                CommittedAt: decision.CommittedAt,
                ApprovedBy: FindName(decision.ApprovedBy),
                ApprovedAt: decision.ApprovedAt,
                ReviewCount: decision.Reviews.Count,
                LatestReviewQuality: decision.Reviews.FirstOrDefault()?.DecisionQuality
            );
        }
    }
}
