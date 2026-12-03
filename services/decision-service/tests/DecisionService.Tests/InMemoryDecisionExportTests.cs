using DecisionService.Decisions;
using Xunit;

namespace DecisionService.Tests;

public sealed class InMemoryDecisionExportTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Export_maps_actor_names_and_leaves_unresolved_approver_empty(
        bool includeApproverName)
    {
        const int projectId = 10;
        var ct = CancellationToken.None;
        var repository = new InMemoryDecisionRepository();
        var draft = await repository.CreateAsync(
            projectId, 1,
            new CreateDecisionDraftRequest(
                Title: "Actor names",
                ContextSummary: null,
                RiskLevel: DecisionRiskLevel.HIGH,
                ConfidenceScore: null,
                Reasoning: null,
                Topic: null,
                IsReferenceCase: false,
                PlannedDecisionDate: null,
                Signals: null,
                Options: null,
                ParentDecisionIds: null),
            ct);

        var committed = await repository.TransitionAsync(
            draft.Slug, 2, DecisionTransitionAction.Commit, ct);
        Assert.Equal(DecisionStatus.AWAITING_APPROVAL, committed?.Status);

        var approved = await repository.TransitionAsync(
            draft.Slug, 3, DecisionTransitionAction.Approve, ct);
        Assert.Equal(DecisionStatus.COMMITTED, approved?.Status);

        var names = new Dictionary<int, string>
        {
            [1] = "Alex Morgan",
            [2] = "Sam Chen"
        };
        if (includeApproverName)
        {
            names.Add(3, "qa-approver");
        }

        var exporter = new InMemoryDecisionExportRepository(
            repository, new TestDisplayNameLookup(names));
        var rows = new List<DecisionExportRow>();
        await foreach (var row in exporter.ExportAsync(projectId, new DecisionFilters(), ct))
        {
            rows.Add(row);
        }

        var exported = Assert.Single(rows);
        Assert.Equal("Alex Morgan", exported.Author);
        Assert.Equal("Sam Chen", exported.CommittedBy);
        Assert.Equal(includeApproverName ? "qa-approver" : null, exported.ApprovedBy);
    }

    private sealed class TestDisplayNameLookup(IReadOnlyDictionary<int, string> names)
        : IDecisionUserDisplayNameLookup
    {
        public Task<IReadOnlyDictionary<int, string>> GetNamesAsync(
            int[] userIds, CancellationToken ct)
        {
            Assert.Equal(new[] { 1, 2, 3 }, userIds.OrderBy(id => id).ToArray());
            return Task.FromResult(names);
        }
    }
}