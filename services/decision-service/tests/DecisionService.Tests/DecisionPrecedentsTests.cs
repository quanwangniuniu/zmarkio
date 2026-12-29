using DecisionService.Decisions;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionPrecedentsTests(MigratedDatabase database) : IClassFixture<MigratedDatabase>
{
    private static readonly CancellationToken Ct = CancellationToken.None;
    private readonly PostgresDecisionRepository repository = database.Repository();

    [Fact]
    public async Task Ranks_matches_and_explains_why()
    {
        var draft = await Create("Draft", "budget", DecisionRiskLevel.HIGH, Signal("ROAS", "SLIGHT_DECREASE"));
        var best = await Create("Best", "budget", DecisionRiskLevel.HIGH, Signal("ROAS", "SHARP_DECREASE"), isReferenceCase: true);
        var topicOnly = await Create("Topic only", "budget", DecisionRiskLevel.LOW);
        var opposite = await Create("Opposite", "pricing", DecisionRiskLevel.HIGH, Signal("ROAS", "SHARP_INCREASE"));
        await Create("Still draft", "budget", DecisionRiskLevel.HIGH, Signal("ROAS", "SLIGHT_DECREASE"));
        await Commit(best, topicOnly, opposite);

        var items = (await Precedents(draft))!.Items;

        Assert.Equal(new[] { best, topicOnly }, items.Select(item => item.Id));
        Assert.Equal(75, items[0].Score);
        Assert.Equal("Ship it", items[0].SelectedOptionText);
        Assert.Equal(new[] { "ROAS ↓", "topic Budget", "risk HIGH", "reference case" }, items[0].matchedReasons);
    }

    [Fact]
    public async Task Only_returns_projects_the_user_belongs_to()
    {
        var draft = await Create("Membership draft", "other", null, Signal("CPA", "SHARP_INCREASE"));
        var member = await Create("Member", "creative", null, Signal("CPA", "MODERATE_INCREASE"), projectId: MigratedDatabase.OtherProjectId);
        var outsider = await Create("Outsider", "creative", null, Signal("CPA", "MODERATE_INCREASE"), projectId: MigratedDatabase.UnauthorizedProjectId);
        await Commit(member, outsider);

        Assert.Equal(new[] { member }, (await Precedents(draft))!.Items.Select(item => item.Id));
    }

    [Fact]
    public async Task Empty_without_matches_and_null_for_missing_decision()
    {
        var draft = await Create("Lonely draft", "other", null, Signal("CPM", "VOLATILE"));

        Assert.Empty((await Precedents(draft))!.Items);
        Assert.Null(await repository.GetPrecedentsAsync("missing-slug", MigratedDatabase.UserId, false, Ct));
    }

    private async Task<int> Create(
        string title, string topic, DecisionRiskLevel? risk, DecisionSignalInput? signal = null,
        bool isReferenceCase = false, int projectId = MigratedDatabase.ProjectId) =>
        (await repository.CreateAsync(projectId, MigratedDatabase.UserId,
            new(title, "Context", risk, 70, "Reasoning", topic, isReferenceCase, null,
                signal is null ? [] : [signal], [new DecisionOptionInput("Ship it", true, 0)], null),
            Ct)).Id;

    private static DecisionSignalInput Signal(string metric, string movement) =>
        new(metric, movement, "LAST_7_DAYS", null, null, null, 12.5m, "%", null);

    private Task Commit(params int[] ids) =>
        database.Execute($"UPDATE decisions SET status = 'COMMITTED', committed_at = now() WHERE id IN ({string.Join(",", ids)})");

    private Task<DecisionPrecedentsResponse?> Precedents(int id) =>
        repository.GetPrecedentsAsync(id.ToString(), MigratedDatabase.UserId, false, Ct);
}
