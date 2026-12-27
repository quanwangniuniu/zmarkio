using DecisionService.Decisions;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionListTests(MigratedDatabase database) : IClassFixture<MigratedDatabase>
{
    private static readonly CancellationToken Ct = CancellationToken.None;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Filters_alone_and_combined_match_literal_search_and_half_open_dates(bool postgres)
    {
        IDecisionRepository repository = postgres ? database.Repository() : new InMemoryDecisionRepository();
        var marker = "list_" + Guid.NewGuid().ToString("N");
        var seed = DraftMergePatchTests.Seed() with
        {
            Title = marker + " Sale 50%_off!\\",
            ContextSummary = "MixedCASE context",
            RiskLevel = DecisionRiskLevel.LOW,
            Topic = marker,
            Signals = null,
            Options = null,
        };
        // Keep this fixture separate from the paging test so standalone filters need no q guard.
        var target = await repository.CreateAsync(12, 1, seed, Ct);
        await Task.Delay(1); // Distinct creation times at PostgreSQL microsecond precision.
        var other = await repository.CreateAsync(12, 2, seed with
        {
            Title = marker + " Sale 50XXoff!\\", ContextSummary = null,
            RiskLevel = null, Topic = marker + "x",
        }, Ct);
        Assert.True(target.CreatedAt < other.CreatedAt);
        await repository.CreateAsync(11, 1, seed, Ct);
        target = (await repository.TransitionAsync(target.Slug, 1, DecisionTransitionAction.Commit, Ct))!;

        foreach (var query in new[]
        {
            new DecisionListQuery(Q: "50%_off!\\"),
            new DecisionListQuery(Q: "mixedcase"),
            new DecisionListQuery(Topic: marker),
            new DecisionListQuery(RiskLevel: DecisionRiskLevel.LOW),
            new DecisionListQuery(AuthorId: 1),
            new DecisionListQuery(CreatedTo: other.CreatedAt),
            new DecisionListQuery(CommittedFrom: target.CommittedAt),
            new DecisionListQuery(CommittedTo: target.CommittedAt!.Value.AddTicks(10)),
            new DecisionListQuery(Q: marker, RiskLevel: DecisionRiskLevel.LOW),
            new DecisionListQuery(Q: marker, AuthorId: 1),
            new DecisionListQuery(Q: marker, CreatedFrom: target.CreatedAt, CreatedTo: target.CreatedAt.AddTicks(10)),
            new DecisionListQuery(Q: marker, CommittedFrom: target.CommittedAt),
            new DecisionListQuery(Q: marker, CommittedTo: target.CommittedAt!.Value.AddTicks(10)),
            new DecisionListQuery(DecisionStatus.COMMITTED, Q: marker, Topic: marker,
                RiskLevel: DecisionRiskLevel.LOW, AuthorId: 1,
                CreatedFrom: target.CreatedAt, CreatedTo: target.CreatedAt.AddTicks(10),
                CommittedFrom: target.CommittedAt, CommittedTo: target.CommittedAt.Value.AddTicks(10)),
        })
            Assert.Equal(target.Id, Assert.Single((await repository.ListAsync(12, query, Ct)).Items).Id);

        Assert.Equal(other.Id, Assert.Single((await repository.ListAsync(12,
            new DecisionListQuery(CreatedFrom: other.CreatedAt), Ct)).Items).Id);

        foreach (var query in new[]
        {
            new DecisionListQuery(RiskLevel: DecisionRiskLevel.HIGH),
            new DecisionListQuery(AuthorId: long.MaxValue),
            new DecisionListQuery(CreatedFrom: other.CreatedAt.AddTicks(10)),
            new DecisionListQuery(CreatedTo: target.CreatedAt),
            new DecisionListQuery(CommittedFrom: target.CommittedAt!.Value.AddTicks(10)),
            new DecisionListQuery(CommittedTo: target.CommittedAt),
            new DecisionListQuery(Q: marker, Topic: marker.ToUpperInvariant()),
            new DecisionListQuery(Q: marker, CreatedTo: target.CreatedAt),
            new DecisionListQuery(Q: marker, CommittedTo: target.CommittedAt),
            new DecisionListQuery(Q: marker, CommittedFrom: target.CommittedAt!.Value.AddTicks(10)),
            new DecisionListQuery(DecisionStatus.ARCHIVED, Q: marker),
            new DecisionListQuery(Q: marker, RiskLevel: DecisionRiskLevel.HIGH),
            new DecisionListQuery(Q: marker, AuthorId: long.MaxValue),
        })
            Assert.Empty((await repository.ListAsync(12, query, Ct)).Items);

        await repository.DeleteAsync(other.Slug, 2, Ct);
        Assert.Equal(target.Id, Assert.Single((await repository.ListAsync(12, new DecisionListQuery(Q: marker), Ct)).Items).Id);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Paging_survives_edits_to_unread_rows_and_supports_legacy_offset(bool postgres)
    {
        IDecisionRepository repository = postgres ? database.Repository() : new InMemoryDecisionRepository();
        var topic = Guid.NewGuid().ToString("N");
        var created = new List<DecisionDetailDto>();
        for (var i = 0; i < 7; i++)
            created.Add(await repository.CreateAsync(10, 1, DraftMergePatchTests.Seed() with
            { Topic = topic, Signals = null, Options = null }, Ct));
        // Exercise the tie-breaker and microsecond precision against actual PostgreSQL timestamps.
        if (postgres)
            await database.Execute($"UPDATE decisions SET created_at = '2026-01-01T12:00:00.123456Z' WHERE topic = '{topic}'");
        var expected = created.Select(x => x.Id).Reverse().ToArray();
        var query = new DecisionListQuery(PageSize: 2, PageToken: "0", Topic: topic);
        var first = await repository.ListAsync(10, query, Ct);
        Assert.Equal(expected.Take(2), first.Items.Select(x => x.Id));
        Assert.StartsWith("v1.", first.NextPageToken);
        var legacy = await repository.ListAsync(10, query with { PageToken = "2" }, Ct);
        Assert.Equal(expected.Skip(2).Take(2), legacy.Items.Select(x => x.Id));
        Assert.Equal(first.Items.Select(x => x.Id),
            (await repository.ListAsync(10, query with { PageToken = "-1" }, Ct)).Items.Select(x => x.Id));

        var seen = first.Items.Select(x => x.Id).ToList();
        var token = first.NextPageToken;
        while (token is not null)
        {
            foreach (var item in created)
                await repository.UpdateDraftAsync(item.Slug, 1, DraftMergePatchTests.Parse("{\"title\":\"Edited between pages\"}"), Ct);
            var next = await repository.ListAsync(10, query with { PageToken = token }, Ct);
            seen.AddRange(next.Items.Select(x => x.Id));
            token = next.NextPageToken;
        }
        Assert.Equal(expected, seen);
        Assert.Equal(seen.Count, seen.Distinct().Count());
        var last = (await repository.ListAsync(10, query with { PageSize = 100 }, Ct)).Items[^1];
        Assert.Empty((await repository.ListAsync(10, query with
        { PageToken = new DecisionListPosition(last.CreatedAt, last.Id).Encode() }, Ct)).Items);
    }

    [Theory]
    [InlineData("garbage")]
    [InlineData("v1.!")]
    [InlineData("v2.MTox")]
    [InlineData("v1.OTIyMzM3MjAzNjg1NDc3NTgwNzox")]
    [InlineData("2147483648")]
    public void Invalid_cursor_is_rejected(string token) =>
        Assert.Throws<DecisionValidationException>(() => DecisionListPosition.Parse(token));

    [Fact]
    public void Cursor_preserves_timestamp_precision_and_bigint_id()
    {
        var position = new DecisionListPosition(DateTimeOffset.Parse("2026-01-01T12:00:00.123456+11:00"), long.MaxValue);
        Assert.Equal(position, DecisionListPosition.Parse(position.Encode()).Cursor);
    }

    [Fact]
    public async Task Project_seek_index_is_present_and_valid()
    {
        Assert.Equal(1, await database.Count("""
            SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE c.relname = 'decisions_project_created_idx' AND i.indisvalid AND i.indisready
              AND pg_get_indexdef(i.indexrelid) LIKE '%(project_id, created_at DESC, id DESC)%'
              AND pg_get_expr(i.indpred, i.indrelid) = '(is_deleted = false)'
            """));
    }
}
