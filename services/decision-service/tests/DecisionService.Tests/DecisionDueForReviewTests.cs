using DecisionService.Decisions;
using DecisionService.Decisions.DueForReview;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;
using Xunit;

namespace DecisionService.Tests;

public sealed class PostgresDecisionDueForReviewTests(MigratedDatabase database) : IClassFixture<MigratedDatabase>
{
    private static readonly DateTimeOffset AsOf = DateTimeOffset.Parse("2026-06-10T12:00:00Z");
    private static readonly CancellationToken Ct = CancellationToken.None;

    private readonly PostgresDecisionDueForReviewRepository due = new(new TenantConnectionFactory(
        database.DataSource,
        new DjangoJwtValidator(Options.Create(new DjangoJwtOptions { SigningKey = "test-signing-key" })),
        new HttpContextAccessor()));

    private static async Task<DecisionDetailDto> CreateAsync(
        IDecisionRepository repository, int project, DateTimeOffset? planned,
        DecisionStatus status = DecisionStatus.COMMITTED)
    {
        var decision = await repository.CreateAsync(project, 1, DraftMergePatchTests.Seed() with
        {
            RiskLevel = status == DecisionStatus.AWAITING_APPROVAL ? DecisionRiskLevel.HIGH : DecisionRiskLevel.LOW,
            // Match the existing UTC write convention used by the frontend.
            PlannedDecisionDate = planned?.ToUniversalTime(), Signals = null, ParentDecisionIds = null,
        }, Ct);
        if (status != DecisionStatus.DRAFT)
            decision = (await repository.TransitionAsync(decision.Slug, 1, DecisionTransitionAction.Commit, Ct))!;
        if (status == DecisionStatus.REVIEWED)
            decision = (await repository.CreateReviewAsync(decision.Slug, 1, new DecisionReviewInput("Outcome", "Reflection", "ACCEPTABLE"), Ct))!;
        if (status == DecisionStatus.ARCHIVED)
            decision = (await repository.TransitionAsync(decision.Slug, 1, DecisionTransitionAction.Archive, Ct))!;
        Assert.Equal(status, decision.Status);
        return decision;
    }

    [Fact]
    public async Task Postgres_boundaries_ordering_and_review_transition()
    {
        var repository = database.Repository();
        const int project = MigratedDatabase.ProjectId;
        const int otherProject = MigratedDatabase.OtherProjectId;
        var empty = await due.ListAsync(project, AsOf, 20, null, Ct);
        Assert.Empty(empty.Items);
        Assert.Equal(0, empty.TotalCount);
        var expected = new List<int>();
        foreach (var hours in new[] { 0, 23, 24, 25, 120, 120 })
        {
            var decision = await CreateAsync(repository, project, AsOf.AddHours(-hours));
            expected.Add(decision.Id);
        }
        // Normalize this offset input to UTC before writing the exact-boundary fixture.
        var offset = await CreateAsync(repository, project, AsOf.ToOffset(TimeSpan.FromHours(11)));
        expected.Add(offset.Id);
        await CreateAsync(repository, project, AsOf.AddSeconds(1));
        await CreateAsync(repository, project, null);
        foreach (var status in new[] { DecisionStatus.DRAFT, DecisionStatus.AWAITING_APPROVAL, DecisionStatus.REVIEWED, DecisionStatus.ARCHIVED })
            await CreateAsync(repository, project, AsOf.AddDays(-10), status);
        var deleted = await CreateAsync(repository, project, AsOf.AddDays(-10));
        Assert.True(await repository.DeleteAsync(deleted.Slug, 1, Ct));
        var other = await CreateAsync(repository, otherProject, AsOf.AddDays(-10));

        var page = await due.ListAsync(project, AsOf, 20, null, Ct);
        var items = page.Items;
        var orderedIds = new[] { expected[4], expected[5], expected[3], expected[2],
            expected[1], expected[0], offset.Id };
        Assert.Equal(orderedIds, items.Select(x => x.Id));
        Assert.Equal(new[] { 5, 5, 1, 1, 0, 0, 0 }, items.Select(x => x.DaysOverdue));
        Assert.All(items, item =>
        {
            Assert.Equal(project, item.ProjectId);
            Assert.Equal(DecisionStatus.COMMITTED, item.Status);
            Assert.Equal(DecisionRiskLevel.LOW, item.RiskLevel);
            Assert.False(item.HasReviews);
        });
        Assert.Equal(items.Count, page.TotalCount);
        var first = await due.ListAsync(project, AsOf, 1, null, Ct);
        Assert.Equal(7, first.TotalCount);
        Assert.Equal(orderedIds[0], Assert.Single(first.Items).Id);
        Assert.StartsWith("v1.", first.NextPageToken);
        var rest = await due.ListAsync(project, AsOf, 6, first.NextPageToken, Ct);
        Assert.Equal(orderedIds.Skip(1), rest.Items.Select(x => x.Id));
        Assert.Equal(7, rest.TotalCount);
        Assert.Null(rest.NextPageToken);
        var beyond = await due.ListAsync(project, AsOf, 2, "10", Ct);
        Assert.Empty(beyond.Items);
        Assert.Equal(7, beyond.TotalCount);
        // Query offsets represent the same instant and must preserve ordering, days and count.
        foreach (var hours in new[] { -7, 11 })
        {
            var offsetAsOf = AsOf.ToOffset(TimeSpan.FromHours(hours));
            var offsetPage = await due.ListAsync(project, offsetAsOf, 20, null, Ct);
            var offsetItems = offsetPage.Items;
            Assert.Equal(orderedIds, offsetItems.Select(x => x.Id));
            Assert.Equal(new[] { 5, 5, 1, 1, 0, 0, 0 }, offsetItems.Select(x => x.DaysOverdue));
            Assert.Equal(7, offsetPage.TotalCount);
        }
        Assert.Equal(other.Id, Assert.Single((await due.ListAsync(otherProject, AsOf, 20, null, Ct)).Items).Id);

        var review = new DecisionReviewInput("Outcome", "Reflection", "ACCEPTABLE");
        var reviewed = await repository.CreateReviewAsync(items[0].Slug, 1, review, Ct);
        Assert.Equal(DecisionStatus.REVIEWED, reviewed?.Status);
        var afterReview = await due.ListAsync(project, AsOf, 20, null, Ct);
        Assert.Equal(orderedIds.Skip(1), afterReview.Items.Select(x => x.Id));
        Assert.Equal(items.Count - 1, afterReview.TotalCount);

        await repository.CreateReviewAsync(other.Slug, 1, review, Ct);
        var lastReviewed = await due.ListAsync(otherProject, AsOf, 1, null, Ct);
        Assert.Empty(lastReviewed.Items);
        Assert.Equal(0, lastReviewed.TotalCount);
        Assert.Null(lastReviewed.NextPageToken);
    }

    [Fact]
    public async Task Review_existence_is_independent_of_status_and_deleted_reviews_do_not_exclude()
    {
        var repository = database.Repository();
        var active = await CreateAsync(repository, 12, AsOf);
        var deleted = await CreateAsync(repository, 12, AsOf);
        var reviewed = await CreateAsync(repository, 12, AsOf, DecisionStatus.REVIEWED);
        var predraft = await CreateAsync(repository, 12, AsOf, DecisionStatus.DRAFT);
        await database.Execute($"""
            UPDATE decisions SET status = 'PREDRAFT' WHERE id = {predraft.Id};
            INSERT INTO decision_reviews
                (decision_id, created_at, updated_at, is_deleted, outcome_text, reflection_text, quality, reviewed_at)
            VALUES ({active.Id}, now(), now(), false, 'Outcome', 'Reflection', 'ACCEPTABLE', now()),
                   ({deleted.Id}, now(), now(), true, 'Outcome', 'Reflection', 'ACCEPTABLE', now()),
                   ({reviewed.Id}, now(), now(), true, 'Outcome', 'Reflection', 'ACCEPTABLE', now());
            """);
        Assert.Equal(DecisionStatus.COMMITTED, (await repository.GetAsync(active.Slug, Ct))!.Status);
        var before = await due.ListAsync(12, AsOf, 20, null, Ct);
        Assert.Equal(deleted.Id, Assert.Single(before.Items).Id);
        Assert.Equal(1, before.TotalCount);
        await database.Execute($"UPDATE decision_reviews SET is_deleted = true WHERE decision_id = {active.Id}");
        var after = await due.ListAsync(12, AsOf, 20, null, Ct);
        Assert.Equal(new[] { active.Id, deleted.Id },
            after.Items.Select(x => x.Id));
        Assert.Equal(2, after.TotalCount);
    }

    [Fact]
    public async Task Missing_slug_and_unrecognized_risk_keep_the_list_fallbacks()
    {
        const int project = MigratedDatabase.InactiveMembershipProjectId;
        var decision = await CreateAsync(database.Repository(), project, AsOf);
        await database.Execute($"UPDATE decisions SET slug = NULL, risk_level = 'unknown' WHERE id = {decision.Id}");

        var page = await due.ListAsync(project, AsOf, 20, null, Ct);
        var item = Assert.Single(page.Items);
        Assert.Equal($"decision-{decision.Id}", item.Slug);
        Assert.Null(item.RiskLevel);
    }
}
