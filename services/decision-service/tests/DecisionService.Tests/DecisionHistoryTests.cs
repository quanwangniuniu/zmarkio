using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using DecisionService.Decisions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Testcontainers.PostgreSql;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionHistoryDatabase : IAsyncLifetime
{
    public const int Owner = 1;
    public const int OtherOrgUser = 2;
    public const int NonMember = 3;
    public const int Viewer = 4;
    public const int ProjectId = 10;
    public const int DecisionId = 300;
    public const string DecisionSlug = "budget-shift";
    public const int OtherDecisionId = 301;
    public const int ConcurrentDecisionId = 302;
    public const string PublicSlug = "legacy-public";

    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:16-alpine").Build();

    public NpgsqlDataSource DataSource { get; private set; } = null!;

    public WebApplicationFactory<Program> Api { get; private set; } = null!;

    public async Task InitializeAsync()
    {
        await postgres.StartAsync();
        DataSource = NpgsqlDataSource.Create(postgres.GetConnectionString());
        await Execute($"""
            CREATE TABLE public.core_organization (id bigint PRIMARY KEY, slug varchar NOT NULL);
            CREATE TABLE public.core_customuser (
                id bigint PRIMARY KEY,
                email varchar NOT NULL,
                username varchar NOT NULL,
                first_name varchar NOT NULL DEFAULT '',
                last_name varchar NOT NULL DEFAULT '',
                is_superuser boolean NOT NULL DEFAULT false,
                is_active boolean NOT NULL DEFAULT true,
                auth_token_version integer NOT NULL DEFAULT 0,
                organization_id bigint,
                current_organization_id bigint
            );
            INSERT INTO public.core_organization VALUES (1, 'acme'), (2, 'globex');
            INSERT INTO public.core_customuser (id, email, username, first_name, last_name, organization_id) VALUES
                ({Owner}, 'ada@acme.test', 'ada', 'Ada', 'Lovelace', 1),
                ({OtherOrgUser}, 'bob@globex.test', 'bob', '', '', 2),
                ({NonMember}, 'cy@acme.test', 'cy', '', '', 1),
                ({Viewer}, 'viv@acme.test', 'viv', '', '', 1);
            """);
        foreach (var (schema, org) in new[] { ("public", 1), ("org_acme", 1), ("org_globex", 2) })
        {
            await Execute((schema == "public" ? "" : $"CREATE SCHEMA {schema};")
                + TenantIsolationTests.Tables(schema)
                + TransitionsTable(schema)
                + $"""
                INSERT INTO {schema}.core_project (id, name, organization_id) VALUES ({ProjectId}, 'Launch', {org});
                """);
        }
        await Execute($"""
            INSERT INTO org_acme.core_projectmember (user_id, project_id, role) VALUES
                ({Owner}, {ProjectId}, 'owner'),
                ({Viewer}, {ProjectId}, 'viewer');
            INSERT INTO org_acme.decisions (id, slug, title, status, project_id, project_seq) VALUES
                ({DecisionId}, '{DecisionSlug}', 'Shift budget', 'ARCHIVED', {ProjectId}, 1),
                ({OtherDecisionId}, 'unrelated', 'Unrelated', 'COMMITTED', {ProjectId}, 2),
                ({ConcurrentDecisionId}, 'concurrent', 'Concurrent', 'COMMITTED', {ProjectId}, 3);
            -- Newest first by id: 6, 3, 2, 1. Id 4 is soft-deleted and id 5 belongs to another
            -- decision. Ids 3 and 6 share a timestamp, so only the id can order them.
            INSERT INTO org_acme.decision_state_transitions
                (id, from_status, to_status, triggered_by_id, "timestamp", decision_id, is_deleted) VALUES
                (1, 'DRAFT', 'AWAITING_APPROVAL', {Owner}, '2026-01-01T09:00:00Z', {DecisionId}, false),
                (2, 'AWAITING_APPROVAL', 'COMMITTED', {Viewer}, '2026-01-02T09:00:00Z', {DecisionId}, false),
                (3, 'COMMITTED', 'REVIEWED', NULL, '2026-01-03T09:00:00Z', {DecisionId}, false),
                (4, 'REVIEWED', 'ARCHIVED', {Owner}, '2026-01-03T09:00:00Z', {DecisionId}, true),
                (5, 'DRAFT', 'COMMITTED', {Owner}, '2026-01-04T09:00:00Z', {OtherDecisionId}, false),
                (6, 'REVIEWED', 'ARCHIVED', {Owner}, '2026-01-03T09:00:00Z', {DecisionId}, false);
            SELECT setval(pg_get_serial_sequence('org_acme.decision_state_transitions', 'id'), 100);
            INSERT INTO public.decisions (id, slug, title, status, project_id, project_seq)
            VALUES (900, '{PublicSlug}', 'Legacy public row', 'COMMITTED', {ProjectId}, 1);
            """);

        Api = new PostgresApiFactory(postgres.GetConnectionString());
    }

    public async Task DisposeAsync()
    {
        await Api.DisposeAsync();
        await DataSource.DisposeAsync();
        await postgres.DisposeAsync();
    }

    public HttpClient Client(int? userId)
    {
        var client = Api.CreateClient();
        if (userId is int id)
        {
            client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(id));
        }
        return client;
    }

    public async Task Execute(string sql)
    {
        await using var command = DataSource.CreateCommand(sql);
        await command.ExecuteNonQueryAsync();
    }

    private static string TransitionsTable(string s) => $"""
        CREATE TABLE {s}.decision_state_transitions (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
            is_deleted boolean NOT NULL DEFAULT false, from_status varchar(20) NOT NULL, to_status varchar(20) NOT NULL,
            transition_method varchar(50) NOT NULL DEFAULT 'test', metadata jsonb, "timestamp" timestamptz NOT NULL,
            note text, decision_id bigint NOT NULL, triggered_by_id bigint);
        """;

    private sealed class PostgresApiFactory(string connectionString) : WebApplicationFactory<Program>
    {
        protected override IHost CreateHost(IHostBuilder builder)
        {
            // The storage branch is selected before WebApplicationBuilder.Build().
            builder.ConfigureHostConfiguration(config => config.AddInMemoryCollection(
                new Dictionary<string, string?>
                {
                    ["DECISION_SERVICE_STORAGE"] = "postgres",
                    ["DJANGO_JWT_SIGNING_KEY"] = JwtTestTokenFactory.SigningKey,
                    ["ConnectionStrings:DecisionDb"] = connectionString,
                }));
            return base.CreateHost(builder);
        }
    }
}

public sealed class DecisionHistoryTests(DecisionHistoryDatabase database) : IClassFixture<DecisionHistoryDatabase>
{
    private const int Owner = DecisionHistoryDatabase.Owner;
    private const int Viewer = DecisionHistoryDatabase.Viewer;

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    [Fact]
    public async Task Returns_every_transition_newest_first_with_actor()
    {
        using var client = database.Client(Owner);

        var page = await GetHistoryAsync(client, $"/api/decisions/{DecisionHistoryDatabase.DecisionId}/history");

        Assert.Equal(new long[] { 6, 3, 2, 1 }, page.Items.Select(item => item.Id));
        Assert.Null(page.NextPageToken);
        Assert.Equal(
            new DecisionHistoryItemDto(6, DecisionStatus.REVIEWED, DecisionStatus.ARCHIVED, Owner, "Ada Lovelace",
                DateTimeOffset.Parse("2026-01-03T09:00:00Z")),
            page.Items[0]);
        // Without a first or last name, the actor name falls back to the username.
        Assert.Equal((Viewer, "viv"), (page.Items[2].ActorId, page.Items[2].ActorName));
        // System transitions have no actor.
        Assert.Equal((null, null), (page.Items[1].ActorId, page.Items[1].ActorName));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(100)]
    public async Task Paging_through_every_page_returns_each_transition_once(int pageSize)
    {
        using var client = database.Client(Owner);

        var (ids, requests) = await WalkAsync(client, DecisionHistoryDatabase.DecisionSlug, pageSize);

        Assert.Equal(new long[] { 6, 3, 2, 1 }, ids);
        Assert.Equal((int)Math.Ceiling(4.0 / pageSize), requests);
    }

    [Fact]
    public async Task Transition_recorded_between_pages_does_not_shift_later_pages()
    {
        await database.Execute($"""
            INSERT INTO org_acme.decision_state_transitions (id, from_status, to_status, triggered_by_id, "timestamp", decision_id)
            VALUES (50, 'DRAFT', 'COMMITTED', {Owner}, '2026-02-01T09:00:00Z', {DecisionHistoryDatabase.ConcurrentDecisionId}),
                   (51, 'COMMITTED', 'REVIEWED', {Owner}, '2026-02-02T09:00:00Z', {DecisionHistoryDatabase.ConcurrentDecisionId}),
                   (52, 'REVIEWED', 'ARCHIVED', {Owner}, '2026-02-03T09:00:00Z', {DecisionHistoryDatabase.ConcurrentDecisionId});
            """);
        using var client = database.Client(Owner);
        var path = $"/api/decisions/{DecisionHistoryDatabase.ConcurrentDecisionId}/history?pageSize=2";

        var first = await GetHistoryAsync(client, path);
        // A new transition lands at the top of the history while the client is paging.
        await database.Execute($"""
            INSERT INTO org_acme.decision_state_transitions (from_status, to_status, triggered_by_id, "timestamp", decision_id)
            VALUES ('ARCHIVED', 'ARCHIVED', {Owner}, '2026-02-04T09:00:00Z', {DecisionHistoryDatabase.ConcurrentDecisionId});
            """);
        var second = await GetHistoryAsync(client, $"{path}&nextPageToken={first.NextPageToken}");

        Assert.Equal(new long[] { 52, 51 }, first.Items.Select(item => item.Id));
        Assert.Equal(new long[] { 50 }, second.Items.Select(item => item.Id));
        Assert.Null(second.NextPageToken);
    }

    [Fact]
    public async Task Viewer_role_can_read_history()
    {
        using var client = database.Client(Viewer);

        using var response = await client.GetAsync($"/api/decisions/{DecisionHistoryDatabase.DecisionSlug}/history");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Theory]
    [InlineData(null, DecisionHistoryDatabase.PublicSlug, HttpStatusCode.Unauthorized)]
    [InlineData(DecisionHistoryDatabase.NonMember, DecisionHistoryDatabase.DecisionSlug, HttpStatusCode.Forbidden)]
    [InlineData(DecisionHistoryDatabase.OtherOrgUser, DecisionHistoryDatabase.DecisionSlug, HttpStatusCode.NotFound)]
    [InlineData(DecisionHistoryDatabase.Owner, "no-such-decision", HttpStatusCode.NotFound)]
    public async Task Without_view_access_responds_exactly_like_the_detail_endpoint(
        int? userId, string lookup, HttpStatusCode expected)
    {
        using var client = database.Client(userId);

        using var detail = await client.GetAsync($"/api/decisions/{lookup}");
        using var history = await client.GetAsync($"/api/decisions/{lookup}/history");

        Assert.Equal(expected, detail.StatusCode);
        Assert.Equal(detail.StatusCode, history.StatusCode);
        Assert.Equal(await detail.Content.ReadAsStringAsync(), await history.Content.ReadAsStringAsync());
    }

    private static async Task<(List<long> Ids, int Requests)> WalkAsync(HttpClient client, string lookup, int pageSize)
    {
        var ids = new List<long>();
        var requests = 0;
        string? token = null;
        do
        {
            var path = $"/api/decisions/{lookup}/history?pageSize={pageSize}"
                + (token is null ? "" : $"&nextPageToken={token}");
            var page = await GetHistoryAsync(client, path);
            requests++;
            Assert.InRange(page.Items.Count, 1, pageSize);
            ids.AddRange(page.Items.Select(item => item.Id));
            token = page.NextPageToken;
        }
        while (token is not null && requests < 20);
        return (ids, requests);
    }

    private static async Task<DecisionHistoryResponse> GetHistoryAsync(HttpClient client, string path)
    {
        using var response = await client.GetAsync(path);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<DecisionHistoryResponse>(Json))!;
    }
}
