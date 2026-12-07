using System.Net;
using System.Net.Http.Json;
using System.IO.Pipelines;
using System.Text;
using DecisionService.Decisions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Microsoft.VisualBasic.FileIO;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionExportTests(MigratedDatabase database)
    : IClassFixture<MigratedDatabase>, IAsyncLifetime
{
    private readonly PostgresDecisionExportRepository exportRepository =
        new PostgresDecisionExportRepository(new TenantConnectionFactory(
            database.DataSource,
            new DjangoJwtValidator(Options.Create(
                new DjangoJwtOptions { SigningKey = "test-signing-key" })),
            new HttpContextAccessor()));

    public Task InitializeAsync() => database.Execute("""
        ALTER TABLE public.core_customuser
            ADD COLUMN IF NOT EXISTS first_name varchar(150) NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS last_name varchar(150) NOT NULL DEFAULT '',
            ADD COLUMN IF NOT EXISTS username varchar(150) NOT NULL DEFAULT '';
        """);

    public Task DisposeAsync() => Task.CompletedTask;

    [Fact]
    public async Task Export_writes_display_names_in_person_columns()
    {
        const int projectId = 538;
        const int approverId = 3;
        await database.Execute($"""
            UPDATE public.core_customuser
            SET first_name = 'Alex', last_name = 'Morgan', username = 'alex-morgan'
            WHERE id = {MigratedDatabase.UserId};

            UPDATE public.core_customuser
            SET username = 'qa-committer'
            WHERE id = {MigratedDatabase.SuperuserId};

            INSERT INTO public.core_customuser (id, first_name, last_name, username)
            VALUES ({approverId}, 'Taylor', 'Reed', 'qa-approver');

            INSERT INTO core_project (id, name, organization_id)
            VALUES ({projectId}, 'Person columns export test', 1);

            INSERT INTO decisions (
                created_at, updated_at, project_id, project_seq, title, status,
                author_id, committed_by_id, committed_at, approved_by_id, approved_at
            )
            VALUES
                (now() - interval '1 minute', now() - interval '1 minute',
                 {projectId}, 1, 'Decision without approval', 'COMMITTED',
                 {MigratedDatabase.UserId}, {MigratedDatabase.SuperuserId}, now() - interval '1 minute', NULL, NULL),
                (now() - interval '1 minute', now(),
                 {projectId}, 2, 'Decision with approval', 'COMMITTED',
                 {MigratedDatabase.UserId}, {MigratedDatabase.SuperuserId}, now() - interval '1 minute', {approverId}, now());
            """);

        var service = new DecisionExportService(exportRepository);
        using var output = new MemoryStream();
        var writer = PipeWriter.Create(output, new StreamPipeWriterOptions(leaveOpen: true));
        try
        {
            await service.WriteCsvAsync(
                projectId, new DecisionFilters(), writer, CancellationToken.None);
        }
        finally
        {
            await writer.CompleteAsync();
        }

        var csv = Encoding.UTF8.GetString(output.ToArray()).TrimStart('\uFEFF');
        using var input = new StringReader(csv);
        using var parser = new TextFieldParser(input);
        parser.SetDelimiters(",");
        parser.HasFieldsEnclosedInQuotes = true;

        var headers = parser.ReadFields()!;
        var approvedRow = parser.ReadFields()!;
        var unapprovedRow = parser.ReadFields()!;
        var approvedByIndex = Array.IndexOf(headers, "approved_by");

        Assert.Equal("Alex Morgan", approvedRow[Array.IndexOf(headers, "author")]);
        Assert.Equal("qa-committer", approvedRow[Array.IndexOf(headers, "committed_by")]);
        Assert.Equal("Taylor Reed", approvedRow[approvedByIndex]);
        Assert.Equal(string.Empty, unapprovedRow[approvedByIndex]);
    }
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
                {projectId}, seq, 'Decision ' || seq, 'DRAFT', {MigratedDatabase.UserId}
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
        var repository = database.Repository();
        var firstPage = await repository.ListAsync(
            exportProjectId, filters.Status, 1, 0, ct,
            riskLevel: filters.RiskLevel,
            committedFrom: filters.CommittedFrom,
            committedTo: filters.CommittedTo);
        Assert.Equal("1", firstPage.NextPageToken);
        var secondPage = await repository.ListAsync(
            exportProjectId, filters.Status, 1, int.Parse(firstPage.NextPageToken!), ct,
            riskLevel: filters.RiskLevel,
            committedFrom: filters.CommittedFrom,
            committedTo: filters.CommittedTo);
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
                created_at, updated_at, project_id, project_seq, title, status
            )
            VALUES (now(), now(), {projectId}, 1, 'Review sample', 'REVIEWED')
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
        Assert.Equal(2L, exported.ReviewCount);
        Assert.Equal("EXCELLENT", exported.LatestReviewQuality);
    }
}
public sealed class DecisionExportHttpTests
{
       [Fact]
    public async Task Export_for_empty_project_returns_csv_header()
    {
        await using var factory = new ExportApiFactory();
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");

        using var response = await client.GetAsync("/api/decisions/export?project_id=12");

        response.EnsureSuccessStatusCode();
        Assert.Equal("text/csv", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal("decision-log-12.csv", response.Content.Headers.ContentDisposition?.FileName);

        var bytes = await response.Content.ReadAsByteArrayAsync();
        var csv = Encoding.UTF8.GetString(bytes);
        Assert.Equal(
            "\uFEFFproject_seq,title,status,risk_level,confidence,topic,selected_option_text,author," +
            "committed_by,committed_at,approved_by,approved_at,review_count,latest_review_quality\r\n",
            csv);
    }

    [Theory]
    [InlineData("+1+1", true)]
    [InlineData("  =1+1", true)]
    [InlineData("\n=1+1", true)]
    [InlineData("\nLaunch phase one", false)]
    [InlineData("  Launch phase one\r\nContinue after approval", false)]
    public async Task Export_preserves_quotes_commas_newlines_and_unicode(
        string option, bool needsApostrophe)
    {
        await using var factory = new ExportApiFactory();
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");

        const string title = "Café budget, \"First draft\"";

        using var created = await client.PostAsJsonAsync(
            "/api/decisions/drafts?project_id=12",
            new
            {
                title,
                options = new[] { new { text = option, isSelected = true, order = 1 } }
            });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);

        using var response = await client.GetAsync("/api/decisions/export?project_id=12");
        response.EnsureSuccessStatusCode();

        var bytes = await response.Content.ReadAsByteArrayAsync();
        var csv = Encoding.UTF8.GetString(bytes);
        Assert.StartsWith("\uFEFF", csv);
        Assert.Contains("\"Café budget, \"\"First draft\"\"\"", csv);

        using var input = new StringReader(csv[1..]);
        using var parser = new TextFieldParser(input);
        parser.SetDelimiters(",");
        parser.HasFieldsEnclosedInQuotes = true;
        parser.TrimWhiteSpace = false;

        var headers = parser.ReadFields()!;
        var row = parser.ReadFields()!;

        Assert.Equal(14, headers.Length);
        Assert.Equal(headers.Length, row.Length);
        Assert.Equal(title, row[Array.IndexOf(headers, "title")]);
        var expectedOption = needsApostrophe ? "'" + option : option;
        Assert.Equal(expectedOption, row[Array.IndexOf(headers, "selected_option_text")]);
        Assert.True(parser.EndOfData);
    }
    [Fact]
    public async Task Export_returns_forbidden_without_project_view_permission()
    {
        await using var factory = new ExportApiFactory(allowView: false);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");

        using var response = await client.GetAsync("/api/decisions/export?project_id=12");

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.NotEqual("text/csv", response.Content.Headers.ContentType?.MediaType);
    }
    [Theory]
    [InlineData("")]
    [InlineData("?project_id=0")]
    [InlineData("?project_id=-1")]
    [InlineData("?project_id=12&committed_from=2026-12-02T00:00:00Z&committed_to=2026-12-01T00:00:00Z")]
    public async Task Export_rejects_invalid_request(string query)
    {
        await using var factory = new ExportApiFactory();
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");

        using var response = await client.GetAsync($"/api/decisions/export{query}");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.NotEqual("text/csv", response.Content.Headers.ContentType?.MediaType);
    }

    private sealed class ExportApiFactory(bool allowView = true) : WebApplicationFactory<Program>
    {
        protected override IHost CreateHost(IHostBuilder builder)
        {
            builder.ConfigureHostConfiguration(config => config.AddInMemoryCollection(
                new Dictionary<string, string?> { ["DECISION_SERVICE_STORAGE"] = "in-memory" }));
            return base.CreateHost(builder);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(
                new Dictionary<string, string?> { ["DJANGO_JWT_SIGNING_KEY"] = "test-signing-key" }));

            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IDecisionAccessService>();
                services.AddSingleton<IDecisionAccessService>(new ExportTestAccessService(allowView));
            });
        }
    }

    private sealed class ExportTestAccessService(bool allowView) : IDecisionAccessService
    {
        public Task<DecisionAccessContext?> AuthorizeAsync(
            HttpRequest request, int? projectId, DecisionAccessAction action, CancellationToken ct)
        {
            if (string.IsNullOrWhiteSpace(request.Headers.Authorization))
            {
                return Task.FromResult<DecisionAccessContext?>(null);
            }

            var allowed = projectId == 12 && (action switch
            {
                DecisionAccessAction.View => allowView && HttpMethods.IsGet(request.Method),
                DecisionAccessAction.Edit => HttpMethods.IsPost(request.Method),
                _ => false,
            });

            return Task.FromResult<DecisionAccessContext?>(new DecisionAccessContext(
                allowed, 42, "tester@example.com", false, projectId, 7, "Organization Admin", 2));
        }
    }
}
