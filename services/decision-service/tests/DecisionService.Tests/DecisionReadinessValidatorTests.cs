using DecisionService.Decisions;
using Xunit;

namespace DecisionService.Tests;

// Exercise each readiness rule through the in-memory repository's commit operation.
public sealed class DecisionReadinessValidatorTests
{
    internal static CreateDecisionDraftRequest ReadyDraft() =>
        new("Launch", "Campaign results", DecisionRiskLevel.LOW, 80, "CTR improved",
            null, false, null,
            [new DecisionSignalInput("CTR", "increased", "last 7 days", null, null, null, 12m, "%", null)],
            [new("Launch", true, 1), new("Wait", false, 2)], null);

    // Break one rule at a time and require exactly its field error.
    // Keep two options when testing selection so the minimum count still passes.
    [Theory]
    [InlineData("title", "title")]
    [InlineData("context", "ContextSummary")]
    [InlineData("reasoning", "Reasoning")]
    [InlineData("risk", "RiskLevel")]
    [InlineData("confidence", "ConfidenceScore")]
    [InlineData("no signals", "signals")]
    [InlineData("one option", "options")]
    [InlineData("none selected", "selected_option")]
    [InlineData("both selected", "selected_option")]
    public async Task Commit_reports_only_the_violated_rule(string scenario, string expectedField)
    {
        var ready = ReadyDraft();
        var invalid = scenario switch
        {
            "title" => ready with { Title = " " },
            "context" => ready with { ContextSummary = " " },
            "reasoning" => ready with { Reasoning = " " },
            "risk" => ready with { RiskLevel = null },
            "confidence" => ready with { ConfidenceScore = null },
            "no signals" => ready with { Signals = [] },
            "one option" => ready with { Options = [ready.Options![0]] },
            "none selected" or "both selected" => ready with
            {
                Options = ready.Options!.Select(o => o with { IsSelected = scenario == "both selected" }).ToArray()
            },
            _ => throw new ArgumentOutOfRangeException(nameof(scenario))
        };

        var repository = new InMemoryDecisionRepository();
        var draft = await repository.CreateAsync(10, 1, invalid, CancellationToken.None);
        var error = await Assert.ThrowsAsync<DecisionValidationException>(() =>
            repository.TransitionAsync(draft.Slug, 1, DecisionTransitionAction.Commit, CancellationToken.None));

        Assert.Equal(expectedField, Assert.Single(error.Errors.Keys));
    }
}
