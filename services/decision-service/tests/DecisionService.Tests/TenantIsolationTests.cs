using System.Net;
using System.Net.Http.Json;
using DecisionService.Decisions;
using DecisionService.Decisions.Relationships;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Npgsql;
using Testcontainers.PostgreSql;
using Xunit;

namespace DecisionService.Tests;

public sealed class TenantIsolationTests : IAsyncLifetime
{
    private const string SigningKey = "test-signing-key";
    private const int AcmeUser = 1;
    private const int GlobexUser = 2;
    private const int SharedProject = 10;
    private const string GlobexSlug = "globex-secret";

    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:16-alpine").Build();
    private NpgsqlDataSource dataSource = null!;

    public async Task InitializeAsync()
    {
        await postgres.StartAsync();
        dataSource = NpgsqlDataSource.Create(postgres.GetConnectionString());
        await Execute("""
            CREATE TABLE public.core_organization (id bigint PRIMARY KEY, slug varchar NOT NULL);
            CREATE TABLE public.core_customuser (
                id bigint PRIMARY KEY,
                email varchar NOT NULL,
                is_superuser boolean NOT NULL DEFAULT false,
                is_active boolean NOT NULL DEFAULT true,
                auth_token_version integer NOT NULL DEFAULT 0,
                organization_id bigint,
                current_organization_id bigint
            );
            INSERT INTO public.core_organization VALUES (1, 'acme'), (2, 'globex');
            INSERT INTO public.core_customuser (id, email, organization_id, current_organization_id) VALUES
                (1, 'a@acme.test', 1, NULL),
                (2, 'b@globex.test', 2, NULL);
            """);
        await Execute(Tables("public") + $"""
            INSERT INTO public.decisions (id, slug, title, status, project_id, project_seq)
            VALUES (900, 'legacy-public', 'Legacy public row', 'DRAFT', {SharedProject}, 1);
            """);
        foreach (var (schema, org) in new[] { ("org_acme", 1), ("org_globex", 2) })
        {
            await Execute($"CREATE SCHEMA {schema};" + Tables(schema) + $"""
                INSERT INTO {schema}.core_project (id, name, organization_id) VALUES ({SharedProject}, '{schema}', {org});
                INSERT INTO {schema}.core_projectmember (user_id, project_id, role) VALUES ({org}, {SharedProject}, 'owner');
                """);
        }
        await Execute($"""
            INSERT INTO org_globex.decisions (id, slug, title, status, project_id, project_seq)
            VALUES (500, '{GlobexSlug}', 'Globex secret', 'DRAFT', {SharedProject}, 1);
            """);
    }

    public async Task DisposeAsync()
    {
        await dataSource.DisposeAsync();
        await postgres.DisposeAsync();
    }

    [Fact]
    public async Task Due_for_review_serializes_page_dates_days_and_count()
    {
        var planned = DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.AddHours(-121).ToUnixTimeMilliseconds());
        await Execute($"""
            INSERT INTO org_acme.decisions (id, slug, title, status, project_id, project_seq, planned_decision_date)
            VALUES (101, 'own-due', 'Own due', 'COMMITTED', 10, 1, '{planned:O}');
            """);
        await using var factory = new PostgresApiFactory(postgres.GetConnectionString());
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(AcmeUser));
        using var response = await client.GetAsync("/api/decisions/due_for_review?project_id=10");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = System.Text.Json.JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal(1, json.RootElement.GetProperty("totalCount").GetInt32());
        Assert.Equal(System.Text.Json.JsonValueKind.Null, json.RootElement.GetProperty("nextPageToken").ValueKind);
        var item = Assert.Single(json.RootElement.GetProperty("items").EnumerateArray());
        Assert.False(item.TryGetProperty("decision", out _));
        Assert.Equal(new[] { "daysOverdue", "hasReviews", "id", "plannedDecisionDate", "projectId", "projectSeq", "riskLevel", "slug", "status", "title" },
            item.EnumerateObject().Select(x => x.Name).OrderBy(x => x));
        Assert.Equal(101, item.GetProperty("id").GetInt32());
        Assert.Equal("own-due", item.GetProperty("slug").GetString());
        Assert.Equal("Own due", item.GetProperty("title").GetString());
        Assert.Equal(1, item.GetProperty("projectSeq").GetInt32());
        Assert.Equal("COMMITTED", item.GetProperty("status").GetString());
        Assert.Equal(System.Text.Json.JsonValueKind.Null, item.GetProperty("riskLevel").ValueKind);
        Assert.Equal(10, item.GetProperty("projectId").GetInt32());
        Assert.False(item.GetProperty("hasReviews").GetBoolean());
        Assert.Equal(planned, item.GetProperty("plannedDecisionDate").GetDateTimeOffset());
        Assert.Equal(5, item.GetProperty("daysOverdue").GetInt32());
    }

    [Theory]
    [InlineData("")]
    [InlineData("?project_id=invalid")]
    [InlineData("?project_id=10&pageSize=invalid")]
    [InlineData("?project_id=10&pageToken=broken")]
    public async Task Due_for_review_rejects_missing_or_invalid_query_parameters(string query)
    {
        await using var factory = new PostgresApiFactory(postgres.GetConnectionString());
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(AcmeUser));
        client.DefaultRequestHeaders.Add("x-project-id", "10");
        using var response = await client.GetAsync("/api/decisions/due_for_review" + query);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task Due_for_review_rejects_non_positive_project_id_after_authorization(int projectId)
    {
        await Execute($"UPDATE public.core_customuser SET is_superuser = true WHERE id = {AcmeUser};");
        await using var factory = new PostgresApiFactory(postgres.GetConnectionString());
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(AcmeUser));
        using var response = await client.GetAsync($"/api/decisions/due_for_review?project_id={projectId}");
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Project id must be positive.", Assert.Single(errors!["project_id"]));
    }

    [Fact]
    public async Task Due_for_review_preserves_tenant_project_and_view_permissions()
    {
        await Execute("""
            INSERT INTO org_acme.core_project (id, name, organization_id) VALUES (20, 'Restricted', 1);
            INSERT INTO org_acme.decisions (id, slug, title, status, project_id, project_seq, planned_decision_date)
            VALUES (101, 'own-due', 'Own due', 'COMMITTED', 10, 1, '2020-01-01T00:00:00Z'),
                   (102, 'restricted-due', 'Restricted due', 'COMMITTED', 20, 1, '2020-01-01T00:00:00Z');
            UPDATE org_acme.decisions SET risk_level = 'LOW' WHERE id = 101;
            UPDATE org_globex.decisions SET status = 'COMMITTED', planned_decision_date = '2020-01-01T00:00:00Z';
            UPDATE org_acme.core_projectmember SET role = 'viewer';
            """);
        await using var factory = new PostgresApiFactory(postgres.GetConnectionString());
        using var client = factory.CreateClient();
        var path = "/api/decisions/due_for_review";
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync(path + "?project_id=10")).StatusCode);
        client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(AcmeUser));
        using var allowed = await client.GetAsync(path + "?project_id=10");
        Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        using var json = System.Text.Json.JsonDocument.Parse(await allowed.Content.ReadAsStringAsync());
        Assert.Equal(1, json.RootElement.GetProperty("totalCount").GetInt32());
        var item = Assert.Single(json.RootElement.GetProperty("items").EnumerateArray());
        Assert.Equal(101, item.GetProperty("id").GetInt32());
        Assert.Equal("LOW", item.GetProperty("riskLevel").GetString());
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync(path)).StatusCode);
        client.DefaultRequestHeaders.Add("x-project-id", "10");
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync(path + "?project_id=20")).StatusCode);
    }

    [Fact]
    public async Task Created_decision_lands_in_callers_org_schema()
    {
        var created = await Repository(AcmeUser).CreateAsync(SharedProject, AcmeUser, Draft("Acme plan"), CancellationToken.None);

        Assert.Equal(1, await Count("org_acme", created.Slug));
        Assert.Equal(0, await Count("org_globex", created.Slug));
        Assert.Equal(0, await Count("public", created.Slug));
    }

    [Fact]
    public async Task Same_project_id_lists_only_the_callers_org()
    {
        await Repository(AcmeUser).CreateAsync(SharedProject, AcmeUser, Draft("Acme plan"), CancellationToken.None);

        var acme = (await Repository(AcmeUser).ListAsync(SharedProject, new DecisionListQuery(null, 50), CancellationToken.None)).Items.Select(item => item.Title).ToList();
        var globex = (await Repository(GlobexUser).ListAsync(SharedProject, new DecisionListQuery(null, 50), CancellationToken.None)).Items.Select(item => item.Title).ToList();

        Assert.Equal(["Acme plan"], acme);
        Assert.Equal(["Globex secret"], globex);
    }

    [Fact]
    public async Task User_cannot_list_read_edit_or_link_another_orgs_decisions()
    {
        var repository = Repository(AcmeUser);
        var own = await repository.CreateAsync(SharedProject, AcmeUser, Draft("Acme plan"), CancellationToken.None);

        Assert.DoesNotContain((await repository.ListAsync(null, new DecisionListQuery(null, 50), CancellationToken.None)).Items, item => item.Title == "Globex secret");
        Assert.Null(await repository.GetAsync(GlobexSlug, CancellationToken.None));
        Assert.Null(await repository.UpdateDraftAsync(GlobexSlug, AcmeUser, new UpdateDecisionDraftRequest(
            "hijacked", null, null, null, null, null, null, null, null, null, null), CancellationToken.None));
        Assert.Null(await repository.UpdateConnectionsAsync(own.Slug, AcmeUser, false, new DecisionConnectionsUpdateRequest([500], null), CancellationToken.None));
        await Execute($"UPDATE public.core_customuser SET is_superuser = true WHERE id = {AcmeUser}");
        var superuser = await Access(AcmeUser).AuthorizeAsync(
            Request(AcmeUser), SharedProject, DecisionAccessAction.Edit, CancellationToken.None);
        Assert.True(superuser is { Allowed: true, IsSuperuser: true });
        Assert.Null(await repository.UpdateConnectionsAsync(
            own.Slug, AcmeUser, superuser!.IsSuperuser, new DecisionConnectionsUpdateRequest([500], null), CancellationToken.None));
        Assert.Equal(0, await Scalar("SELECT count(*) FROM org_acme.decision_edges"));
        Assert.Equal(0, await Scalar("SELECT count(*) FROM org_globex.decision_edges"));
        Assert.Equal("Globex secret", await Scalar<string>($"SELECT title FROM org_globex.decisions WHERE slug = '{GlobexSlug}'"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Parent_validation_errors_are_mapped_to_field_level_400(bool patch)
    {
        await using var factory = new PostgresApiFactory(postgres.GetConnectionString());
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(AcmeUser));
        client.DefaultRequestHeaders.Add("x-project-id", SharedProject.ToString());
        var path = "/api/decisions/drafts";
        if (patch)
        {
            using var created = await client.PostAsJsonAsync(path, new { title = "Existing draft" });
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
            using var draft = System.Text.Json.JsonDocument.Parse(await created.Content.ReadAsStringAsync());
            path += $"/{draft.RootElement.GetProperty("slug").GetString()}";
        }

        var payload = new { parentDecisionIds = new[] { 123 }, topic = "pricing" };
        using var response = patch
            ? await client.PatchAsJsonAsync(path, payload)
            : await client.PostAsJsonAsync(path, payload);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Decision 123 does not exist in this project.", Assert.Single(errors!["parentDecisionIds"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Connections_http_routes_keep_response_and_permissions_with_postgres_di()
    {
        await SeedConnectionsAsync("org_acme");
        await Execute($"""
            UPDATE org_acme.core_projectmember SET role = 'owner' WHERE user_id = {AcmeUser} AND project_id = 20;
            INSERT INTO org_acme.decisions (id, slug, title, status, project_id, project_seq, is_deleted)
            VALUES (105, 'deleted-node', 'Deleted node', 'DRAFT', 20, 4, true);
            INSERT INTO org_acme.decision_edges (created_at, updated_at, edge_type, from_decision_id, to_decision_id)
            VALUES (now(), now(), 'FOLLOW_UP', 101, 105);
            """);
        await using var factory = new PostgresApiFactory(postgres.GetConnectionString());
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", JwtTestTokenFactory.CreateValidToken(AcmeUser));
        using (var scope = factory.Services.CreateScope())
        {
            Assert.Same(scope.ServiceProvider.GetRequiredService<DecisionRelationshipService>(),
                scope.ServiceProvider.GetRequiredService<IDecisionConnectionsOperations>());
        }

        using var edit = await client.PutAsJsonAsync("/api/decisions/source/connections",
            new DecisionConnectionsUpdateRequest([104, 103, 102], null));
        Assert.Equal(HttpStatusCode.OK, edit.StatusCode);
        var payload = await edit.Content.ReadFromJsonAsync<DecisionConnectionsResponse>();
        Assert.NotNull(payload);
        Assert.Equal(new DecisionConnectionSelfDto(101, 1), payload.Self);
        Assert.Equal(new[] { 102, 103 }, payload.Connected.Select(node => node.Id));
        Assert.Equal(new[] { 102, 103 }, payload.Edges.Select(edge => edge.ToId));
        Assert.Equal(1, await Scalar("SELECT count(*) FROM org_acme.decision_edges WHERE from_decision_id = 101 AND to_decision_id = 104"));

        using var read = await client.GetAsync("/api/decisions/101/connections");
        Assert.Equal(HttpStatusCode.OK, read.StatusCode);
        Assert.Equal(await edit.Content.ReadAsStringAsync(), await read.Content.ReadAsStringAsync());

        await Execute($"UPDATE org_acme.core_projectmember SET is_active = false WHERE user_id = {AcmeUser} AND project_id = 21");
        const string snapshot = "SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)::text FROM org_acme.decision_edges e";
        var before = await Scalar<string>(snapshot);
        using var rejected = await client.PutAsJsonAsync("/api/decisions/101/connections",
            new DecisionConnectionsUpdateRequest([104], null));
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        Assert.Equal("Connections could not be updated.",
            (await rejected.Content.ReadFromJsonAsync<Dictionary<string, string>>())!["detail"]);
        Assert.Equal(before, await Scalar<string>(snapshot));
    }

    [Theory]
    [InlineData(false, 103, StatusCodes.Status401Unauthorized, true, false)]
    [InlineData(true, 103, StatusCodes.Status403Forbidden, true, false)]
    [InlineData(true, 104, StatusCodes.Status403Forbidden, true, false)]
    [InlineData(true, null, StatusCodes.Status403Forbidden, true, false)]
    [InlineData(true, 103, StatusCodes.Status403Forbidden, false, false)]
    [InlineData(true, 103, StatusCodes.Status403Forbidden, true, true)]
    public async Task Connections_require_source_project_edit_access(
        bool authenticated, int? targetId, int expectedStatus, bool sourceActive, bool sourceDeleted)
    {
        // Anonymous requests resolve public; a signed-in user resolves org_acme.
        var schema = authenticated ? "org_acme" : "public";
        await SeedConnectionsAsync(schema);
        if (!sourceActive || sourceDeleted)
        {
            await Execute($"""
                UPDATE org_acme.core_projectmember
                SET role = 'owner', is_active = {sourceActive}, is_deleted = {sourceDeleted}
                WHERE user_id = {AcmeUser} AND project_id = 20
                """);
        }

        await AssertConnectionUpdateRejectedAsync(schema, authenticated, "source",
            new DecisionConnectionsUpdateRequest(targetId is int id ? [id] : [], null), expectedStatus);
    }

    [Theory]
    [InlineData(true, 1, false)]
    [InlineData(false, 2, false)]
    [InlineData(false, 2, true)]
    public async Task Connections_reject_deleted_or_other_organization_targets_in_same_schema(
        bool targetDeleted, int targetOrganization, bool isSuperuser)
    {
        await SeedConnectionsAsync("org_acme");
        await Execute($"""
            UPDATE org_acme.core_projectmember SET role = 'owner' WHERE user_id = {AcmeUser} AND project_id = 20;
            UPDATE org_acme.core_project SET is_deleted = {targetDeleted}, organization_id = {targetOrganization} WHERE id = 21;
            UPDATE public.core_customuser SET is_superuser = {isSuperuser} WHERE id = {AcmeUser};
            """);

        await AssertConnectionUpdateRejectedAsync("org_acme", true, "source",
            new DecisionConnectionsUpdateRequest([104], null), StatusCodes.Status400BadRequest);
    }

    [Fact]
    public async Task Connections_reject_membership_revoked_after_source_authorization()
    {
        await SeedConnectionsAsync("org_acme");
        await Execute($"UPDATE org_acme.core_projectmember SET role = 'owner' WHERE user_id = {AcmeUser} AND project_id = 20");

        await AssertConnectionUpdateRejectedAsync("org_acme", true, "source",
            new DecisionConnectionsUpdateRequest([104], null), StatusCodes.Status400BadRequest,
            afterAuthorization: () => Execute($"""
                UPDATE org_acme.core_projectmember SET is_active = false
                WHERE user_id = {AcmeUser} AND project_id = 21
                """));
    }

    [Theory]
    [InlineData("stale-source")]
    [InlineData("2147483647")]
    public async Task Connections_return_not_found_for_unknown_source_lookup(string lookup)
    {
        await SeedConnectionsAsync("org_acme");

        await AssertConnectionUpdateRejectedAsync("org_acme", true, lookup,
            new DecisionConnectionsUpdateRequest([103], null), StatusCodes.Status404NotFound);
    }

    [Theory]
    [InlineData("viewer", "id", false)]
    [InlineData("missing", "sequence", true)]
    [InlineData("inactive", "empty", false)]
    [InlineData("deleted", "null", true)]
    [InlineData("deleted-project", "sequence", false)]
    [InlineData("null-actor", "id", true)]
    [InlineData("inactive-user", "id", false)]
    [InlineData("untrusted-superuser", "cross-project", true)]
    public async Task Connections_write_boundary_rejects_unauthorized_actor(
        string scenario, string input, bool useRepository)
    {
        await SeedConnectionsAsync("org_acme");
        await Execute($"UPDATE org_acme.core_projectmember SET role = 'owner' WHERE user_id = {AcmeUser} AND project_id = 20");
        var change = scenario switch
        {
            "viewer" => "UPDATE org_acme.core_projectmember SET role = 'viewer' WHERE project_id = 20",
            "missing" => "DELETE FROM org_acme.core_projectmember WHERE project_id = 20",
            "inactive" => "UPDATE org_acme.core_projectmember SET is_active = false WHERE project_id = 20",
            "deleted" => "UPDATE org_acme.core_projectmember SET is_deleted = true WHERE project_id = 20",
            "deleted-project" => "UPDATE org_acme.core_project SET is_deleted = true WHERE id = 20",
            "inactive-user" => $"UPDATE public.core_customuser SET is_active = false WHERE id = {AcmeUser}",
            "untrusted-superuser" => "DELETE FROM org_acme.core_projectmember WHERE project_id = 21",
            _ => null,
        };
        if (change is not null)
        {
            await Execute(change);
        }

        var request = input switch
        {
            "id" => new DecisionConnectionsUpdateRequest([103], null),
            "sequence" => new DecisionConnectionsUpdateRequest(null, [3]),
            "empty" => new DecisionConnectionsUpdateRequest([], null),
            "cross-project" => new DecisionConnectionsUpdateRequest([104], null),
            _ => new DecisionConnectionsUpdateRequest(null, null),
        };
        int? actor = scenario == "null-actor" ? null : AcmeUser;
        var superuserHint = scenario is "untrusted-superuser" or "null-actor";
        var connections = Connections(AcmeUser);
        var service = MigratedDatabase.Relationships(connections);
        const string snapshot = "SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)::text FROM org_acme.decision_edges e";
        var before = await Scalar<string>(snapshot);

        var result = useRepository
            ? await new PostgresDecisionRepository(connections, service)
                .UpdateConnectionsAsync("source", actor, superuserHint, request, CancellationToken.None)
            : await service.UpdateConnectionsAsync("source", actor, superuserHint, request, CancellationToken.None);

        Assert.Null(result);
        Assert.Equal(before, await Scalar<string>(snapshot));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Connections_reactivate_deleted_conflict_without_rewriting_active_audit(bool deleted)
    {
        await SeedConnectionsAsync("org_acme");
        await Execute($"""
            UPDATE org_acme.core_projectmember SET role = 'owner' WHERE project_id = 20;
            INSERT INTO org_acme.decision_edges
                (from_decision_id, to_decision_id, edge_type, is_deleted, created_at, updated_at, created_by_id)
            VALUES (101, 103, 'FOLLOW_UP', {deleted}, '2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z', {GlobexUser});
            """);
        var recordId = await Scalar("SELECT id FROM org_acme.decision_edges WHERE from_decision_id = 101 AND to_decision_id = 103");

        var result = await Repository(AcmeUser).UpdateConnectionsAsync(
            "source", AcmeUser, false, new DecisionConnectionsUpdateRequest([103], null), CancellationToken.None);

        Assert.Equal(103, Assert.Single(result!.Connected).Id);
        Assert.Equal(1, await Scalar($"""
            SELECT count(*) FROM org_acme.decision_edges
            WHERE id = {recordId} AND edge_type = 'RELATED' AND is_deleted = false
              AND created_at = '2020-01-01T00:00:00Z' AND updated_at > created_at
              AND created_by_id = {(deleted ? AcmeUser : GlobexUser)}
            """));
    }

    private Task SeedConnectionsAsync(string schema) => Execute($"""
        INSERT INTO {schema}.core_project (id, name, organization_id)
        VALUES (20, 'Source project', 1), (21, 'Target project', 1);
        INSERT INTO {schema}.core_projectmember (user_id, project_id, role)
        VALUES ({AcmeUser}, 20, 'viewer'), ({AcmeUser}, 21, 'owner');
        INSERT INTO {schema}.decisions (id, slug, title, status, project_id, project_seq)
        VALUES (101, 'source', 'Source', 'DRAFT', 20, 1),
               (102, 'original', 'Original connection', 'DRAFT', 20, 2),
               (103, 'local-target', 'Same project target', 'DRAFT', 20, 3),
               (104, 'remote-target', 'Other project target', 'DRAFT', 21, 1);
        INSERT INTO {schema}.decision_edges
            (created_at, updated_at, edge_type, from_decision_id, to_decision_id, created_by_id)
        VALUES (now(), now(), 'RELATED', 101, 102, {AcmeUser});
        """);

    private async Task AssertConnectionUpdateRejectedAsync(
        string schema, bool authenticated, string lookup, DecisionConnectionsUpdateRequest request,
        int expectedStatus, Func<Task>? afterAuthorization = null)
    {
        var context = authenticated ? Request(AcmeUser).HttpContext : new DefaultHttpContext();
        var validator = Validator();
        var connections = new TenantConnectionFactory(
            dataSource, validator, new HttpContextAccessor { HttpContext = context });
        IDecisionAccessService access = new JwtDecisionAccessService(connections, validator);
        if (afterAuthorization is not null)
        {
            access = new AfterAuthorization(access, afterAuthorization);
        }
        var relationships = MigratedDatabase.Relationships(connections);
        var controller = new DecisionConnectionsController(
            new PostgresDecisionRepository(connections, relationships), access, relationships)
        {
            ControllerContext = new ControllerContext { HttpContext = context },
        };
        var edgeSnapshot = $"SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)::text FROM {schema}.decision_edges e";
        var before = await Scalar<string>(edgeSnapshot);
        Assert.NotNull(before);

        var result = await controller.UpdateConnections(lookup, request, CancellationToken.None);

        Assert.Equal(expectedStatus, Assert.IsAssignableFrom<ObjectResult>(result.Result).StatusCode);
        Assert.Equal(before, await Scalar<string>(edgeSnapshot));
    }

    private sealed class AfterAuthorization(IDecisionAccessService access, Func<Task> callback) : IDecisionAccessService
    {
        public async Task<DecisionAccessContext?> AuthorizeAsync(
            HttpRequest request, int? projectId, DecisionAccessAction action, CancellationToken cancellationToken)
        {
            var result = await access.AuthorizeAsync(request, projectId, action, cancellationToken);
            Assert.True(result is { Allowed: true });
            await callback();
            return result;
        }
    }

    [Fact]
    public async Task Member_access_resolves_role_and_org_from_callers_schema()
    {
        var access = await Access(AcmeUser).AuthorizeAsync(
            Request(AcmeUser), SharedProject, DecisionAccessAction.Edit, CancellationToken.None);

        Assert.NotNull(access);
        Assert.Equal("owner", access.Role);
        Assert.Equal(1, access.OrganizationId);
    }

    [Fact]
    public async Task Superuser_access_resolves_org_from_callers_schema()
    {
        await Execute($"UPDATE public.core_customuser SET is_superuser = true WHERE id = {GlobexUser};");

        var access = await Access(GlobexUser).AuthorizeAsync(
            Request(GlobexUser), SharedProject, DecisionAccessAction.Edit, CancellationToken.None);

        Assert.NotNull(access);
        Assert.Equal(2, access.OrganizationId);
    }

    private sealed class PostgresApiFactory(string connectionString) : WebApplicationFactory<Program>
    {
        protected override IHost CreateHost(IHostBuilder builder)
        {
            // The storage branch is selected before WebApplicationBuilder.Build().
            builder.ConfigureHostConfiguration(config => config.AddInMemoryCollection(
                new Dictionary<string, string?>
                {
                    ["DECISION_SERVICE_STORAGE"] = "postgres",
                    ["DJANGO_JWT_SIGNING_KEY"] = SigningKey,
                    ["ConnectionStrings:DecisionDb"] = connectionString,
                }));
            return base.CreateHost(builder);
        }
    }

    private PostgresDecisionRepository Repository(int userId)
    {
        var connections = Connections(userId);
        return new PostgresDecisionRepository(connections, MigratedDatabase.Relationships(connections));
    }

    private JwtDecisionAccessService Access(int userId) => new(Connections(userId), Validator());

    private TenantConnectionFactory Connections(int userId) =>
        new(dataSource, Validator(), new HttpContextAccessor { HttpContext = Request(userId).HttpContext });

    private static HttpRequest Request(int userId)
    {
        var context = new DefaultHttpContext();
        context.Request.Headers.Authorization =
            "Bearer " + JwtTestTokenFactory.CreateValidToken(userId);
        return context.Request;
    }

    private static DjangoJwtValidator Validator() =>
        new(Options.Create(new DjangoJwtOptions
        {
            SigningKey = SigningKey
        }));

    private static CreateDecisionDraftRequest Draft(string title) =>
        new(title, null, null, null, null, null, false, null, null, null, null);

    private async Task<long> Count(string schema, string slug)
    {
        await using var command = dataSource.CreateCommand($"SELECT count(*) FROM {schema}.decisions WHERE slug = @slug");
        command.Parameters.AddWithValue("slug", slug);
        return (long)(await command.ExecuteScalarAsync())!;
    }

    private async Task<long> Scalar(string sql) => await Scalar<long>(sql);

    private async Task<T> Scalar<T>(string sql)
    {
        await using var command = dataSource.CreateCommand(sql);
        return (T)(await command.ExecuteScalarAsync())!;
    }

    private async Task Execute(string sql)
    {
        await using var command = dataSource.CreateCommand(sql);
        await command.ExecuteNonQueryAsync();
    }

    private static string Tables(string s) => $"""
        CREATE TABLE {s}.core_project (
            id bigint PRIMARY KEY, name varchar NOT NULL, organization_id bigint, is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE {s}.core_projectmember (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, user_id bigint NOT NULL, project_id bigint NOT NULL,
            role varchar NOT NULL, is_active boolean NOT NULL DEFAULT true,
            is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE {s}.decisions (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, slug varchar NOT NULL UNIQUE,
            created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
            is_deleted boolean NOT NULL DEFAULT false, title varchar, topic varchar NOT NULL DEFAULT 'general',
            context_summary text, reasoning text, risk_level varchar, confidence integer, status varchar NOT NULL,
            requires_approval boolean NOT NULL DEFAULT false, planned_decision_date timestamptz, committed_at timestamptz,
            approved_at timestamptz, is_reference_case boolean NOT NULL DEFAULT false,
            created_by_agent boolean NOT NULL DEFAULT false, agent_session_id uuid, is_pre_draft boolean NOT NULL DEFAULT false,
            project_id bigint, project_seq integer NOT NULL, author_id bigint, last_edited_by_id bigint,
            committed_by_id bigint, approved_by_id bigint);
        CREATE TABLE {s}.decision_options (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
            is_deleted boolean NOT NULL DEFAULT false, decision_id bigint NOT NULL, text text NOT NULL,
            is_selected boolean NOT NULL DEFAULT false, "order" integer NOT NULL DEFAULT 0);
        CREATE TABLE {s}.decision_signals (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
            is_deleted boolean NOT NULL DEFAULT false, decision_id bigint NOT NULL, author_id bigint, metric varchar,
            movement varchar, period varchar, comparison varchar NOT NULL, scope_type varchar, scope_value varchar,
            delta_value numeric, delta_unit varchar, display_text text NOT NULL, display_text_override text);
        CREATE TABLE {s}.decision_edges (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
            is_deleted boolean NOT NULL DEFAULT false, edge_type varchar NOT NULL, from_decision_id bigint NOT NULL,
            to_decision_id bigint NOT NULL, created_by_id bigint, UNIQUE (from_decision_id, to_decision_id));
        CREATE TABLE {s}.decision_reviews (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, decision_id bigint NOT NULL,
            is_deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE {s}.meetings_meetingdecisionorigin (
            id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, meeting_id bigint NOT NULL, decision_id bigint NOT NULL);
        """;
}
