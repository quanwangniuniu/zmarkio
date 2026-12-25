using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using DecisionService.Decisions;
using DecisionService.Decisions.History;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Testcontainers.PostgreSql;
using Xunit;

namespace DecisionService.Tests;

public class DecisionHistoryDatabase : IAsyncLifetime
{
    public const int Owner = 1;
    public const int OtherOrgUser = 2;
    public const int NonMember = 3;
    public const int Viewer = 4;
    public const int ProjectId = 10;
    public const int OtherProjectId = 11;
    public const int DecisionId = 300;
    public const int OtherDecisionId = 301;
    public const int OtherProjectDecisionId = 302;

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
                + Tables(schema)
                + $"""
                INSERT INTO {schema}.core_project (id, name, organization_id) VALUES
                    ({ProjectId}, 'Launch', {org}), ({OtherProjectId}, 'Other', {org});
                """);
        }
        await Execute($"""
            INSERT INTO org_acme.core_projectmember (user_id, project_id, role) VALUES
                ({Owner}, {ProjectId}, 'owner'),
                ({Viewer}, {ProjectId}, 'viewer');
            INSERT INTO org_acme.decisions (id, project_id) VALUES
                ({DecisionId}, {ProjectId}),
                ({OtherDecisionId}, {ProjectId}),
                ({OtherProjectDecisionId}, {OtherProjectId});
            -- Newest first by id: 6, 3, 2, 1. Id 4 is soft-deleted and id 5 belongs to another
            -- decision. Ids 3 and 6 share a timestamp, so only the id can order them.
            INSERT INTO org_acme.decision_state_transitions
                (id, from_status, to_status, triggered_by_id, "timestamp", decision_id, is_deleted) VALUES
                (1, 'DRAFT', 'AWAITING_APPROVAL', {Owner}, '2026-01-01T09:00:00Z', {DecisionId}, false),
                (2, 'AWAITING_APPROVAL', 'COMMITTED', {Viewer}, '2026-01-02T09:00:00Z', {DecisionId}, false),
                (3, 'COMMITTED', 'REVIEWED', NULL, '2026-01-03T09:00:00Z', {DecisionId}, false),
                (4, 'REVIEWED', 'ARCHIVED', {Owner}, '2026-01-03T09:00:00Z', {DecisionId}, true),
                (5, 'DRAFT', 'COMMITTED', {Owner}, '2026-01-04T09:00:00Z', {OtherDecisionId}, false),
                (6, 'REVIEWED', 'ARCHIVED', {Owner}, '2026-01-03T09:00:00Z', {DecisionId}, false),
                (7, 'DRAFT', 'COMMITTED', {Owner}, '2026-01-05T09:00:00Z', {OtherProjectDecisionId}, false);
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

    // Only the tables and columns that access checks and the history query read.
    private static string Tables(string s) => $"""
        CREATE TABLE {s}.core_project (
            id bigint PRIMARY KEY, name varchar NOT NULL, organization_id bigint, is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE {s}.core_projectmember (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, user_id bigint NOT NULL, project_id bigint NOT NULL,
            role varchar NOT NULL, is_active boolean NOT NULL DEFAULT true, is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE {s}.decisions (
            id bigint PRIMARY KEY, project_id bigint, is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE {s}.decision_state_transitions (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
            is_deleted boolean NOT NULL DEFAULT false, from_status varchar(20) NOT NULL, to_status varchar(20) NOT NULL,
            transition_method varchar(50) NOT NULL DEFAULT 'test', metadata jsonb, "timestamp" timestamptz NOT NULL,
            note text, decision_id bigint NOT NULL, triggered_by_id bigint);
        """;

    private class PostgresApiFactory(string connectionString) : WebApplicationFactory<Program>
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

public class DecisionHistoryTests(DecisionHistoryDatabase database) : IClassFixture<DecisionHistoryDatabase>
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

        var items = await GetHistoryAsync(client, DecisionHistoryDatabase.DecisionId, DecisionHistoryDatabase.ProjectId);

        Assert.Equal(new long[] { 6, 3, 2, 1 }, items.Select(item => item.Id));
        Assert.Equal(
            new DecisionHistoryItemDto
            {
                Id = 6,
                FromStatus = DecisionStatus.REVIEWED,
                ToStatus = DecisionStatus.ARCHIVED,
                ActorId = Owner,
                ActorName = "Ada Lovelace",
                Timestamp = new DateTime(2026, 1, 3, 9, 0, 0, DateTimeKind.Utc),
            },
            items[0]);
        // Without a first or last name, the actor name falls back to the username.
        Assert.Equal((Viewer, "viv"), (items[2].ActorId, items[2].ActorName));
        // System transitions have no actor.
        Assert.Equal((null, null), (items[1].ActorId, items[1].ActorName));
    }

    [Fact]
    public async Task Viewer_role_can_read_history()
    {
        using var client = database.Client(Viewer);

        var items = await GetHistoryAsync(client, DecisionHistoryDatabase.DecisionId, DecisionHistoryDatabase.ProjectId);

        Assert.NotEmpty(items);
    }

    [Fact]
    public async Task Decision_outside_the_given_project_returns_no_history()
    {
        using var client = database.Client(Owner);

        var items = await GetHistoryAsync(client, DecisionHistoryDatabase.OtherProjectDecisionId, DecisionHistoryDatabase.ProjectId);

        Assert.Empty(items);
    }

    [Theory]
    [InlineData(null, DecisionHistoryDatabase.ProjectId)]
    [InlineData(DecisionHistoryDatabase.NonMember, DecisionHistoryDatabase.ProjectId)]
    [InlineData(DecisionHistoryDatabase.OtherOrgUser, DecisionHistoryDatabase.ProjectId)]
    [InlineData(DecisionHistoryDatabase.Owner, DecisionHistoryDatabase.OtherProjectId)]
    public async Task Without_view_access_returns_no_history(int? userId, int projectId)
    {
        using var client = database.Client(userId);

        var items = await GetHistoryAsync(client, DecisionHistoryDatabase.DecisionId, projectId);

        Assert.Empty(items);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task Non_positive_decision_id_returns_no_history(int decisionId)
    {
        using var client = database.Client(Owner);

        var items = await GetHistoryAsync(client, decisionId, DecisionHistoryDatabase.ProjectId);

        Assert.Empty(items);
    }

    [Fact]
    public async Task Missing_project_id_is_rejected()
    {
        using var client = database.Client(Owner);

        using var response = await client.GetAsync($"/api/decisions/{DecisionHistoryDatabase.DecisionId}/history");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    private static string HistoryPath(int decisionId, int projectId) =>
        $"/api/decisions/{decisionId}/history?project_id={projectId}";

    private static async Task<List<DecisionHistoryItemDto>> GetHistoryAsync(HttpClient client, int decisionId, int projectId)
    {
        using var response = await client.GetAsync(HistoryPath(decisionId, projectId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<List<DecisionHistoryItemDto>>(Json))!;
    }
}

public class DecisionHistoryValidatorTests
{
    private readonly DecisionHistoryValidator validator = new();

    [Theory]
    [InlineData(1, 1, true)]
    [InlineData(0, 1, false)]
    [InlineData(-1, 1, false)]
    [InlineData(1, 0, false)]
    [InlineData(1, -1, false)]
    public void Accepts_only_positive_ids(int decisionId, int projectId, bool expected)
    {
        Assert.Equal(expected, validator.IsValid(decisionId, projectId));
    }
}
