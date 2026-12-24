using DecisionService.Decisions;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionDueForReviewTests
{
    internal static readonly DateTimeOffset AsOf = DateTimeOffset.Parse("2026-06-10T12:00:00Z");
    internal static readonly CancellationToken Ct = CancellationToken.None;

    [Fact]
    public Task In_memory_boundaries_ordering_and_review_transition() =>
        VerifyAsync(new InMemoryDecisionRepository(), 10, 11);

    internal static async Task<DecisionDetailDto> CreateAsync(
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
        if (status is DecisionStatus.REVIEWED or DecisionStatus.ARCHIVED)
            decision = (await repository.TransitionAsync(decision.Slug, 1,
                status == DecisionStatus.REVIEWED ? DecisionTransitionAction.MarkReviewed : DecisionTransitionAction.Archive, Ct))!;
        Assert.Equal(status, decision.Status);
        return decision;
    }

    internal static async Task VerifyAsync(IDecisionRepository repository, int project, int otherProject)
    {
        var empty = await repository.ListDueForReviewAsync(project, AsOf, 20, null, Ct);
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

        var page = await repository.ListDueForReviewAsync(project, AsOf, 20, null, Ct);
        var items = page.Items;
        var orderedIds = new[] { expected[4], expected[5], expected[3], expected[2],
            expected[1], expected[0], offset.Id };
        Assert.Equal(orderedIds, items.Select(x => x.Decision.Id));
        Assert.Equal(new[] { 5, 5, 1, 1, 0, 0, 0 }, items.Select(x => x.DaysOverdue));
        Assert.All(items, item =>
        {
            Assert.Equal(project, item.Decision.ProjectId);
            Assert.Equal(DecisionStatus.COMMITTED, item.Decision.Status);
            Assert.False(item.Decision.HasReviews);
        });
        Assert.Equal(items.Count, page.TotalCount);
        var first = await repository.ListDueForReviewAsync(project, AsOf, 1, null, Ct);
        Assert.Equal(7, first.TotalCount);
        Assert.Equal(orderedIds[0], Assert.Single(first.Items).Decision.Id);
        Assert.StartsWith("v1.", first.NextPageToken);
        var rest = await repository.ListDueForReviewAsync(project, AsOf, 6, first.NextPageToken, Ct);
        Assert.Equal(orderedIds.Skip(1), rest.Items.Select(x => x.Decision.Id));
        Assert.Equal(7, rest.TotalCount);
        Assert.Null(rest.NextPageToken);
        var beyond = await repository.ListDueForReviewAsync(project, AsOf, 2, "10", Ct);
        Assert.Empty(beyond.Items);
        Assert.Equal(7, beyond.TotalCount);
        // Query offsets represent the same instant and must preserve ordering, days and count.
        foreach (var hours in new[] { -7, 11 })
        {
            var offsetAsOf = AsOf.ToOffset(TimeSpan.FromHours(hours));
            var offsetPage = await repository.ListDueForReviewAsync(project, offsetAsOf, 20, null, Ct);
            var offsetItems = offsetPage.Items;
            Assert.Equal(orderedIds, offsetItems.Select(x => x.Decision.Id));
            Assert.Equal(new[] { 5, 5, 1, 1, 0, 0, 0 }, offsetItems.Select(x => x.DaysOverdue));
            Assert.Equal(7, offsetPage.TotalCount);
        }
        Assert.Equal(other.Id, Assert.Single((await repository.ListDueForReviewAsync(otherProject, AsOf, 20, null, Ct)).Items).Decision.Id);

        var review = new DecisionReviewInput("Outcome", "Reflection", "ACCEPTABLE");
        var reviewed = await repository.CreateReviewAsync(items[0].Decision.Slug, 1, review, Ct);
        Assert.Equal(DecisionStatus.REVIEWED, reviewed?.Status);
        var afterReview = await repository.ListDueForReviewAsync(project, AsOf, 20, null, Ct);
        Assert.Equal(orderedIds.Skip(1), afterReview.Items.Select(x => x.Decision.Id));
        Assert.Equal(items.Count - 1, afterReview.TotalCount);

        await repository.CreateReviewAsync(other.Slug, 1, review, Ct);
        var lastReviewed = await repository.ListDueForReviewAsync(otherProject, AsOf, 1, null, Ct);
        Assert.Empty(lastReviewed.Items);
        Assert.Equal(0, lastReviewed.TotalCount);
        Assert.Null(lastReviewed.NextPageToken);
    }
}

public sealed class PostgresDecisionDueForReviewTests(MigratedDatabase database) : IClassFixture<MigratedDatabase>
{
    [Fact]
    public Task Postgres_boundaries_ordering_and_review_transition() =>
        DecisionDueForReviewTests.VerifyAsync(database.Repository(), 10, 11);

    [Fact]
    public async Task Review_existence_is_independent_of_status_and_deleted_reviews_do_not_exclude()
    {
        // InMemory does not store reviews independently of decision state; use PostgreSQL here.
        var repository = database.Repository();
        var asOf = DecisionDueForReviewTests.AsOf;
        var ct = DecisionDueForReviewTests.Ct;
        var active = await DecisionDueForReviewTests.CreateAsync(repository, 12, asOf);
        var deleted = await DecisionDueForReviewTests.CreateAsync(repository, 12, asOf);
        var reviewed = await DecisionDueForReviewTests.CreateAsync(repository, 12, asOf, DecisionStatus.REVIEWED);
        var predraft = await DecisionDueForReviewTests.CreateAsync(repository, 12, asOf, DecisionStatus.DRAFT);
        await database.Execute($"""
            UPDATE decisions SET status = 'PREDRAFT' WHERE id = {predraft.Id};
            INSERT INTO decision_reviews
                (decision_id, created_at, updated_at, is_deleted, outcome_text, reflection_text, quality, reviewed_at)
            VALUES ({active.Id}, now(), now(), false, 'Outcome', 'Reflection', 'ACCEPTABLE', now()),
                   ({deleted.Id}, now(), now(), true, 'Outcome', 'Reflection', 'ACCEPTABLE', now()),
                   ({reviewed.Id}, now(), now(), true, 'Outcome', 'Reflection', 'ACCEPTABLE', now());
            """);
        Assert.Equal(DecisionStatus.COMMITTED, (await repository.GetAsync(active.Slug, ct))!.Status);
        var before = await repository.ListDueForReviewAsync(12, asOf, 20, null, ct);
        Assert.Equal(deleted.Id, Assert.Single(before.Items).Decision.Id);
        Assert.Equal(1, before.TotalCount);
        await database.Execute($"UPDATE decision_reviews SET is_deleted = true WHERE decision_id = {active.Id}");
        var after = await repository.ListDueForReviewAsync(12, asOf, 20, null, ct);
        Assert.Equal(new[] { active.Id, deleted.Id },
            after.Items.Select(x => x.Decision.Id));
        Assert.Equal(2, after.TotalCount);
    }
}
