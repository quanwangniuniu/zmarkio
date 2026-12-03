using DecisionService.Decisions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;
using Xunit;

namespace DecisionService.Tests;

public sealed class PostgresDecisionExportTests(MigratedDatabase database)
    : IClassFixture<MigratedDatabase>, IAsyncLifetime
{
    private const int UserId = MigratedDatabase.UserId;
    private readonly PostgresDecisionRepository repository = database.Repository();
    private readonly IDecisionExportRepository exportRepository =
        new PostgresDecisionExportRepository(new TenantConnectionFactory(
            database.DataSource,
            new DjangoJwtValidator(Options.Create(new DjangoJwtOptions { SigningKey = "test-signing-key" })),
            new HttpContextAccessor()));

    public Task InitializeAsync() => database.Execute($"""
        ALTER TABLE public.core_customuser
            ADD COLUMN IF NOT EXISTS first_name varchar(150) NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS last_name varchar(150) NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS username varchar(150) NOT NULL DEFAULT '';
        UPDATE public.core_customuser
        SET first_name = 'Alex', last_name = 'Morgan', username = 'alex-morgan'
        WHERE id = {UserId};
        UPDATE public.core_customuser
        SET username = 'qa-approver'
        WHERE id = {MigratedDatabase.SuperuserId};
        """);

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Export_streams_ten_thousand_decisions()
    {
        const int projectId = 536;
        await database.Execute($"""
        INSERT INTO core_project (id, name, organization_id)
        VALUES ({projectId}, 'Large export test', 1);

        INSERT INTO decisions (
            created_at, updated_at, project_id, project_seq, title, status, author_id
        )
        SELECT now(), now() + seq * interval '1 second',
                {projectId}, seq, 'Decision ' || seq, 'DRAFT', {UserId}
        FROM generate_series(1, 10000) AS series(seq);
        """);

        var service = new DecisionExportService(exportRepository);
        var pipe = new System.IO.Pipelines.Pipe(
            new System.IO.Pipelines.PipeOptions(
                pauseWriterThreshold: 16 * 1024,
                resumeWriterThreshold: 8 * 1024));

        var writeTask = WriteExportAsync();
        using var reader = new StreamReader(pipe.Reader.AsStream());
        var header = await reader.ReadLineAsync();

        var rowCount = 0;
        string? firstRow = null;
        string? lastRow = null;

        while (await reader.ReadLineAsync() is { } row)
        {
            firstRow ??= row;
            lastRow = row;
            rowCount++;
        }

        await writeTask;

        Assert.StartsWith("project_seq,title,status,", header);
        Assert.Equal(10000, rowCount);
        Assert.StartsWith("10000,Decision 10000,DRAFT,", firstRow);
        Assert.StartsWith("1,Decision 1,DRAFT,", lastRow);

        async Task WriteExportAsync()
        {
            try
            {
                await service.WriteCsvAsync(
                    projectId, new DecisionFilters(), pipe.Writer, CancellationToken.None);
            }
            finally
            {
                await pipe.Writer.CompleteAsync();
            }
        }
    }
    [Fact]
    public async Task Export_matches_all_list_pages_for_combined_filters()
    {
        const int exportProjectId = 535;
        await database.Execute($"""
        INSERT INTO core_project (id, name, organization_id)
        VALUES ({exportProjectId}, 'CSV export test', 1);

        INSERT INTO decisions (
            created_at, updated_at, project_id, project_seq,
            title, status, risk_level, committed_at
        )
        VALUES
            (now(), '2026-11-10 00:00+00', {exportProjectId}, 1,
             'Matches at start', 'COMMITTED', 'HIGH', '2026-11-01 00:00+00'),
            (now(), '2026-11-20 00:00+00', {exportProjectId}, 2,
             'Matches inside range', 'COMMITTED', 'HIGH', '2026-11-15 00:00+00'),
            (now(), now(), {exportProjectId}, 3,
             'Wrong status', 'AWAITING_APPROVAL', 'HIGH', '2026-11-15 00:00+00'),
            (now(), now(), {exportProjectId}, 4,
             'Wrong risk', 'COMMITTED', 'LOW', '2026-11-15 00:00+00'),
            (now(), now(), {exportProjectId}, 5,
             'At excluded end', 'COMMITTED', 'HIGH', '2026-12-01 00:00+00');
        """);

        var filters = new DecisionFilters(
            Status: DecisionStatus.COMMITTED,
            RiskLevel: DecisionRiskLevel.HIGH,
            CommittedFrom: new DateTimeOffset(2026, 11, 1, 0, 0, 0, TimeSpan.Zero),
            CommittedTo: new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero)
        );
        var ct = CancellationToken.None;

        var firstPage = await repository.ListAsync(exportProjectId, filters, 1, 0, ct);
        Assert.Equal("1", firstPage.NextPageToken);
        var secondPage = await repository.ListAsync(
            exportProjectId, filters, 1, int.Parse(firstPage.NextPageToken!), ct);
        Assert.Null(secondPage.NextPageToken);

        var listSequences = new[]
        {
        Assert.Single(firstPage.Items).ProjectSeq,
        Assert.Single(secondPage.Items).ProjectSeq,
    };

        var exportSequences = new List<int>();
        await foreach (var row in exportRepository.ExportAsync(exportProjectId, filters, ct))
        {
            exportSequences.Add(row.ProjectSeq);
        }

        Assert.Equal(new[] { 2, 1 }, listSequences);
        Assert.Equal(listSequences, exportSequences.ToArray());
    }
    [Fact]
    public async Task Export_uses_latest_non_deleted_review()
    {
        const int projectId = 537;
        await database.Execute($"""
        INSERT INTO core_project (id, name, organization_id)
        VALUES ({projectId}, 'Export review test', 1);

        WITH decision AS (
            INSERT INTO decisions (
                created_at, updated_at, project_id, project_seq, title, status,
                author_id, committed_by_id, approved_by_id
            )
        VALUES (
            now(), now(), {projectId}, 1, 'Review sample', 'REVIEWED',
            {UserId}, {UserId},
            (SELECT id FROM public.core_customuser WHERE username = 'qa-approver')
            )
        RETURNING id
        )
        INSERT INTO decision_reviews (
            created_at, updated_at, decision_id, outcome_text, reflection_text,
            quality, reviewed_at, is_deleted
        )
        SELECT now(), now(), decision.id, 'Outcome', 'Reflection',
               r.quality, now() + r.minute_offset * interval '1 minute', r.is_deleted
        FROM decision
        CROSS JOIN (VALUES
            ('ACCEPTABLE', 1, false),
            ('EXCELLENT', 2, false),
            ('POOR', 3, true)
        ) AS r(quality, minute_offset, is_deleted);
        """);

        var rows = new List<DecisionExportRow>();
        await foreach (var row in exportRepository.ExportAsync(
            projectId, new DecisionFilters(), CancellationToken.None))
        {
            rows.Add(row);
        }

        var exported = Assert.Single(rows);
        Assert.Equal("Alex Morgan", exported.Author);
        Assert.Equal("Alex Morgan", exported.CommittedBy);
        Assert.Equal("qa-approver", exported.ApprovedBy);
        Assert.Equal(2L, exported.ReviewCount);
        Assert.Equal("EXCELLENT", exported.LatestReviewQuality);
    }
}