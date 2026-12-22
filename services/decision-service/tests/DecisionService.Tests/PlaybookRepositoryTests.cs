using DecisionService.Decisions;
using DecisionService.Playbooks;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;
using Xunit;

namespace DecisionService.Tests;

// Runs the Postgres playbook repository against a real migrated database (001, 002 and 003 applied).
public sealed class PlaybookRepositoryTests(MigratedDatabase database) : IClassFixture<MigratedDatabase>
{
    private const int UserId = MigratedDatabase.UserId;
    private const int ProjectId = MigratedDatabase.ProjectId;
    private const int OtherProjectId = MigratedDatabase.OtherProjectId;

    private readonly PostgresDecisionRepository decisions = database.Repository();

    private readonly PostgresPlaybookRepository playbooks = new(new TenantConnectionFactory(
        database.DataSource,
        new DjangoJwtValidator(Options.Create(new DjangoJwtOptions { SigningKey = "test-signing-key" })),
        new HttpContextAccessor()));

    [Fact]
    public async Task Create_saves_fields_options_and_required_signals()
    {
        var created = await playbooks.CreateAsync(ProjectId, UserId, Playbook(
            "Budget shift",
            topic: "budget",
            risk: DecisionRiskLevel.HIGH,
            reasoning: "Why move budget?",
            alwaysApproval: true,
            options: [new PlaybookOptionInput("Hold", 2), new PlaybookOptionInput("Shift", 1)],
            signals: [new PlaybookRequiredSignalInput("CTR", "LAST_7_DAYS")]), CancellationToken.None);

        Assert.Equal(ProjectId, created.ProjectId);
        Assert.Equal("Budget shift", created.Name);
        Assert.Equal("budget", created.Topic);
        Assert.Equal(DecisionRiskLevel.HIGH, created.DefaultRiskLevel);
        Assert.Equal("Why move budget?", created.ReasoningPrompt);
        Assert.True(created.AlwaysRequiresApproval);
        Assert.Equal(UserId, created.CreatedBy);
        Assert.Null(created.ArchivedAt);
        // Options come back sorted by their order, not by insertion.
        Assert.Equal(["Shift", "Hold"], created.Options.Select(option => option.Text));
        var signal = Assert.Single(created.RequiredSignals);
        Assert.Equal(("CTR", "LAST_7_DAYS"), (signal.Metric, signal.Period));

        var loaded = await playbooks.GetAsync(created.Id, CancellationToken.None);
        Assert.Equal(created.Id, loaded?.Id);
        Assert.Equal(2, loaded?.Options.Count);
    }

    [Fact]
    public async Task Create_defaults_topic_and_removes_duplicate_required_signals()
    {
        var created = await playbooks.CreateAsync(ProjectId, UserId, Playbook(
            "Defaults",
            topic: null,
            signals:
            [
                new PlaybookRequiredSignalInput("ROAS", "LAST_7_DAYS"),
                new PlaybookRequiredSignalInput(" ROAS ", "LAST_7_DAYS"),
                new PlaybookRequiredSignalInput("ROAS", "LAST_30_DAYS"),
            ]), CancellationToken.None);

        Assert.Equal("general", created.Topic);
        Assert.Equal(2, created.RequiredSignals.Count);
    }

    [Fact]
    public async Task Create_rejects_a_blank_name()
    {
        var error = await Assert.ThrowsAsync<DecisionValidationException>(() =>
            playbooks.CreateAsync(ProjectId, UserId, Playbook("   "), CancellationToken.None));

        Assert.Equal("name", error.Field);
    }

    [Fact]
    public async Task Update_replaces_options_and_required_signals_as_a_whole()
    {
        var created = await playbooks.CreateAsync(ProjectId, UserId, Playbook(
            "Before",
            options: [new PlaybookOptionInput("Old option", 0)],
            signals: [new PlaybookRequiredSignalInput("CTR", "LAST_7_DAYS")]), CancellationToken.None);

        var updated = await playbooks.UpdateAsync(created.Id, ProjectId, Playbook(
            "After",
            topic: "pricing",
            options: [new PlaybookOptionInput("New option", 0)],
            signals: [new PlaybookRequiredSignalInput("CPA", "LAST_30_DAYS")]), CancellationToken.None);

        Assert.NotNull(updated);
        Assert.Equal("After", updated.Name);
        Assert.Equal("pricing", updated.Topic);
        Assert.Equal("New option", Assert.Single(updated.Options).Text);
        Assert.Equal("CPA", Assert.Single(updated.RequiredSignals).Metric);

        Assert.Null(await playbooks.UpdateAsync(int.MaxValue, ProjectId, Playbook("Missing"), CancellationToken.None));
    }

    [Fact]
    public async Task Archive_hides_the_playbook_from_the_default_list_but_keeps_it_readable()
    {
        var created = await playbooks.CreateAsync(ProjectId, UserId, Playbook("To archive"), CancellationToken.None);

        var archived = await playbooks.ArchiveAsync(created.Id, CancellationToken.None);
        var archivedAgain = await playbooks.ArchiveAsync(created.Id, CancellationToken.None);

        Assert.NotNull(archived?.ArchivedAt);
        // Archiving twice keeps the first archive time.
        Assert.Equal(archived.ArchivedAt, archivedAgain?.ArchivedAt);
        Assert.DoesNotContain(await playbooks.ListAsync(ProjectId, false, CancellationToken.None), item => item.Id == created.Id);
        Assert.Contains(await playbooks.ListAsync(ProjectId, true, CancellationToken.None), item => item.Id == created.Id);
        Assert.NotNull((await playbooks.GetAsync(created.Id, CancellationToken.None))?.ArchivedAt);
        Assert.Null(await playbooks.ArchiveAsync(int.MaxValue, CancellationToken.None));
    }

    [Fact]
    public async Task List_returns_project_and_org_wide_playbooks_but_not_other_projects()
    {
        var own = await playbooks.CreateAsync(ProjectId, UserId, Playbook("Own project"), CancellationToken.None);
        var orgWide = await playbooks.CreateAsync(ProjectId, UserId, Playbook("Org wide", orgWide: true), CancellationToken.None);
        var other = await playbooks.CreateAsync(OtherProjectId, UserId, Playbook("Other project"), CancellationToken.None);

        var visible = await playbooks.ListAsync(ProjectId, false, CancellationToken.None);

        Assert.Null(orgWide.ProjectId);
        Assert.Contains(visible, item => item.Id == own.Id);
        Assert.Contains(visible, item => item.Id == orgWide.Id);
        Assert.DoesNotContain(visible, item => item.Id == other.Id);
    }

    [Fact]
    public async Task Usage_counts_live_decisions_and_reviews_and_lists_unused_playbooks_with_zero()
    {
        var used = await playbooks.CreateAsync(ProjectId, UserId, Playbook("Used playbook"), CancellationToken.None);
        var unused = await playbooks.CreateAsync(ProjectId, UserId, Playbook("Unused playbook"), CancellationToken.None);

        var reviewed = await decisions.CreateAsync(ProjectId, UserId, Draft("Reviewed", used.Id), CancellationToken.None);
        await decisions.CreateAsync(ProjectId, UserId, Draft("Open", used.Id), CancellationToken.None);
        var deleted = await decisions.CreateAsync(ProjectId, UserId, Draft("Deleted", used.Id), CancellationToken.None);
        await decisions.TransitionAsync(reviewed.Slug, UserId, DecisionStatus.COMMITTED, CancellationToken.None);
        await decisions.CreateReviewAsync(reviewed.Slug, UserId, new DecisionReviewInput("Hit target", "Would do again", "GOOD"), CancellationToken.None);
        await decisions.DeleteAsync(deleted.Slug, UserId, CancellationToken.None);

        var usage = await playbooks.UsageAsync(ProjectId, CancellationToken.None);

        var usedRow = Assert.Single(usage, row => row.PlaybookId == used.Id);
        Assert.Equal(2, usedRow.DecisionCount);
        Assert.Equal(1, usedRow.ReviewedCount);
        // A playbook nobody used still appears, with zero counts (the LEFT JOIN must not drop it).
        var unusedRow = Assert.Single(usage, row => row.PlaybookId == unused.Id);
        Assert.Equal(0, unusedRow.DecisionCount);
        Assert.Equal(0, unusedRow.ReviewedCount);
    }

    [Fact]
    public async Task Decision_stores_playbook_id_and_keeps_it_after_the_playbook_is_archived()
    {
        var playbook = await playbooks.CreateAsync(ProjectId, UserId, Playbook("Referenced"), CancellationToken.None);
        var created = await decisions.CreateAsync(ProjectId, UserId, Draft("From playbook", playbook.Id), CancellationToken.None);
        var plain = await decisions.CreateAsync(ProjectId, UserId, Draft("No playbook"), CancellationToken.None);

        await playbooks.ArchiveAsync(playbook.Id, CancellationToken.None);

        Assert.Equal(playbook.Id, created.PlaybookId);
        Assert.Equal(playbook.Id, (await decisions.GetAsync(created.Slug, CancellationToken.None))?.PlaybookId);
        Assert.Null((await decisions.GetAsync(plain.Slug, CancellationToken.None))?.PlaybookId);
    }

    private static SavePlaybookRequest Playbook(
        string name,
        string? topic = "pricing",
        DecisionRiskLevel? risk = DecisionRiskLevel.LOW,
        string? reasoning = null,
        bool alwaysApproval = false,
        IReadOnlyList<PlaybookOptionInput>? options = null,
        IReadOnlyList<PlaybookRequiredSignalInput>? signals = null,
        bool orgWide = false) =>
        new(name, topic, risk, reasoning, alwaysApproval, options, signals, orgWide);

    private static CreateDecisionDraftRequest Draft(string title, int? playbookId = null) =>
        new(title, "Context", DecisionRiskLevel.LOW, 70, "Reasoning", "pricing", false, false, null, null,
            [Signal("CTR")], [new DecisionOptionInput("Ship it", true, 0)], null, null, playbookId);

    private static DecisionSignalInput Signal(string metric) =>
        new(metric, "DOWN", "LAST_7_DAYS", null, null, null, 12.5m, "%", null);
}
