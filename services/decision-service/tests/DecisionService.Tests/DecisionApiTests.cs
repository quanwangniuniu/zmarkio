using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using DecisionService.Decisions;
using DecisionService.Decisions.Relationships;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionApiTests
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Due_for_review_routes_serialize_array_dates_days_and_count(bool headerContext)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        if (headerContext) client.DefaultRequestHeaders.Add("x-project-id", "12");
        var repository = factory.Services.GetRequiredService<IDecisionRepository>();
        var planned = DateTimeOffset.UtcNow.AddHours(-121);
        var decision = await DecisionDueForReviewTests.CreateAsync(repository, 12, planned);
        var query = headerContext ? "" : "?project_id=12";
        using var response = await client.GetAsync("/api/decisions/due_for_review" + query);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var item = Assert.Single(json.RootElement.EnumerateArray());
        Assert.Equal(new[] { "daysOverdue", "decision", "plannedDecisionDate" },
            item.EnumerateObject().Select(x => x.Name).OrderBy(x => x));
        Assert.Equal(decision.Id, item.GetProperty("decision").GetProperty("id").GetInt32());
        Assert.Equal(planned, item.GetProperty("plannedDecisionDate").GetDateTimeOffset());
        Assert.Equal(5, item.GetProperty("daysOverdue").GetInt32());
        using var count = await client.GetAsync("/api/decisions/due_for_review/count" + query);
        Assert.Equal(HttpStatusCode.OK, count.StatusCode);
        Assert.Equal("{\"count\":1}", await count.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData("due_for_review")]
    [InlineData("due_for_review/count")]
    public async Task Due_for_review_requires_authentication(string route)
    {
        await using var factory = new DecisionApiFactory(authenticated: false);
        using var client = factory.CreateClient();
        Assert.Equal(HttpStatusCode.Unauthorized,
            (await client.GetAsync("/api/decisions/" + route + "?project_id=12")).StatusCode);
    }

    [Theory]
    [InlineData("due_for_review")]
    [InlineData("due_for_review/count")]
    public async Task Due_for_review_denied_access_returns_forbidden(string route)
    {
        await using var factory = new DecisionApiFactory(authenticated: true, allowed: false);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        Assert.Equal(HttpStatusCode.Forbidden,
            (await client.GetAsync("/api/decisions/" + route + "?project_id=12")).StatusCode);
    }

    [Theory]
    [InlineData("due_for_review")]
    [InlineData("due_for_review/count")]
    public async Task Due_for_review_missing_project_context_matches_list(string route)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        Assert.Equal((await client.GetAsync("/api/decisions")).StatusCode,
            (await client.GetAsync("/api/decisions/" + route)).StatusCode);
    }

    [Theory]
    [InlineData("pageToken=broken")]
    [InlineData("risk_level=INVALID")]
    [InlineData("risk_level=99")]
    [InlineData("author_id=invalid")]
    [InlineData("created_from=invalid")]
    [InlineData("committed_to=invalid")]
    [InlineData("created_from=2026-02-01T00:00:00Z&created_to=2026-01-01T00:00:00Z")]
    [InlineData("committed_from=2026-02-01T00:00:00Z&committed_to=2026-01-01T00:00:00Z")]
    public async Task List_rejects_invalid_query_parameters(string query)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        Assert.Equal(HttpStatusCode.BadRequest,
            (await client.GetAsync($"/api/decisions?project_id=12&{query}")).StatusCode);
    }

    [Fact]
    public async Task List_binds_ticket_filters_and_preserves_pagination_wire_names()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        for (var i = 0; i < 3; i++)
        {
            var response = await client.PostAsJsonAsync("/api/decisions/drafts", DraftMergePatchTests.Seed() with
            { Title = "Offer 50%_off", Topic = "pricing", RiskLevel = DecisionRiskLevel.LOW }, JsonOptions);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        }
        var path = "/api/decisions?project_id=12&pageSize=1&q=50%25_off&topic=pricing&risk_level=LOW&author_id=42"
            + "&created_from=2000-01-01T00:00:00Z&created_to=2100-01-01T00:00:00Z";
        using var firstJson = JsonDocument.Parse(await client.GetStringAsync(path + "&pageToken=0"));
        var first = firstJson.RootElement;
        Assert.Single(first.GetProperty("items").EnumerateArray());
        var token = first.GetProperty("nextPageToken").GetString();
        Assert.StartsWith("v1.", token);
        Assert.False(first.TryGetProperty("next_page_token", out _));
        var next = await client.GetFromJsonAsync<DecisionListResponse>(path + "&pageToken=" + Uri.EscapeDataString(token!), JsonOptions);
        Assert.NotEqual(first.GetProperty("items")[0].GetProperty("id").GetInt32(), Assert.Single(next!.Items).Id);
        Assert.Empty((await client.GetFromJsonAsync<DecisionListResponse>(path + "&committed_from=2000-01-01T00:00:00Z", JsonOptions))!.Items);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/decisions?project_id=12&q=" + new string('x', 201))).StatusCode);
    }

    [Fact]
    public async Task List_requires_authentication()
    {
        await using var factory = new DecisionApiFactory(authenticated: false);
        using var client = factory.CreateClient();

        var response = await client.GetAsync("/api/decisions?project_id=1");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Draft_create_and_list_round_trip_through_http_api()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var createResponse = await client.PostAsJsonAsync("/api/decisions/drafts", new CreateDecisionDraftRequest(
            "Test decision",
            "Move decision API to .NET",
            DecisionRiskLevel.MEDIUM,
            80,
            "Keeps frontend behavior stable while moving ownership.",
            "general",
            false,
            null,
            new[] { new DecisionSignalInput("CTR", "increased", "last 7 days", "vs_previous_period", "campaign", "all", 12.5m, "%", null) },
            new[] { new DecisionOptionInput("Ship migration", true, 1) },
            Array.Empty<int>()
        ));
        Assert.Equal(HttpStatusCode.Created, createResponse.StatusCode);
        Assert.StartsWith("/api/decisions/drafts/", createResponse.Headers.Location?.ToString());

        var listResponse = await client.GetFromJsonAsync<DecisionListResponse>("/api/decisions?project_id=12", JsonOptions);

        Assert.NotNull(listResponse);
        var item = Assert.Single(listResponse!.Items);
        Assert.Equal("Test decision", item.Title);
        Assert.Equal(12, item.ProjectId);

        var graphResponse = await client.GetFromJsonAsync<DecisionGraphResponse>("/api/decisions/graph?project_id=12", JsonOptions);

        Assert.NotNull(graphResponse);
        var node = Assert.Single(graphResponse!.Nodes);
        Assert.Equal(item.Id, node.Id);
        Assert.Equal("Test decision", node.Title);
    }

    [Fact]
    public async Task Draft_create_returns_origin_meeting_when_origin_meeting_id_is_supplied()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var createResponse = await client.PostAsJsonAsync("/api/decisions/drafts", new Dictionary<string, object?>
        {
            ["title"] = "Decision from meeting",
            ["origin_meeting_id"] = 99,
        });

        Assert.Equal(HttpStatusCode.Created, createResponse.StatusCode);
        var decision = await createResponse.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);
        Assert.NotNull(decision);
        Assert.NotNull(decision!.OriginMeeting);
        Assert.Equal(99, decision.OriginMeeting!.Id);
    }

    [Fact]
    public async Task Draft_create_ignores_client_supplied_agent_provenance()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var createResponse = await client.PostAsJsonAsync("/api/decisions/drafts", new Dictionary<string, object?>
        {
            ["title"] = "Forged provenance",
            ["createdByAgent"] = true,
            ["agentSessionId"] = Guid.NewGuid(),
        });

        Assert.Equal(HttpStatusCode.Created, createResponse.StatusCode);
        var created = await createResponse.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);
        Assert.NotNull(created);
        Assert.False(created!.CreatedByAgent);
        Assert.Null(created.AgentSessionId);
    }

    [Fact]
    public async Task Draft_patch_rejects_origin_meeting_id()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var createResponse = await client.PostAsJsonAsync("/api/decisions/drafts", new CreateDecisionDraftRequest(
            "Existing decision",
            null,
            null,
            null,
            null,
            "general",
            false,
            null,
            null,
            null,
            null
        ));
        var decision = await createResponse.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);

        var patchResponse = await client.PatchAsJsonAsync($"/api/decisions/drafts/{decision!.Slug}", new Dictionary<string, object?>
        {
            ["title"] = "Updated",
            ["origin_meeting_id"] = 100,
        });

        Assert.Equal(HttpStatusCode.BadRequest, patchResponse.StatusCode);
    }

    [Fact]
    public async Task In_memory_connections_route_shares_the_decision_repository_instance()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var repository = factory.Services.GetRequiredService<IDecisionRepository>();
        Assert.Same(repository, factory.Services.GetRequiredService<IDecisionConnectionsOperations>());
        var draft = await repository.CreateAsync(12, 1,
            new CreateDecisionDraftRequest("Connection source", null, null, null, null, null,
                false, null, null, null, null), CancellationToken.None);

        using var response = await client.GetAsync($"/api/decisions/{draft.Slug}/connections");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var payload = await response.Content.ReadFromJsonAsync<DecisionConnectionsResponse>();
        Assert.NotNull(payload);
        Assert.Equal(draft.Id, payload.Self.Id);
        Assert.Empty(payload.Connected);
        Assert.Empty(payload.Edges);
    }

    [Fact]
    public async Task In_memory_returns_explicit_errors_for_unsupported_relationship_writes()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var repository = factory.Services.GetRequiredService<IDecisionRepository>();
        var draft = await repository.CreateAsync(12, 42,
            new CreateDecisionDraftRequest("Original", null, null, null, null, null,
                false, null, null, null, []), CancellationToken.None);

        using var put = await client.PutAsJsonAsync($"/api/decisions/{draft.Slug}/connections",
            new DecisionConnectionsUpdateRequest([], null));
        using var create = await client.PostAsJsonAsync("/api/decisions/drafts",
            new CreateDecisionDraftRequest("Unsupported", null, null, null, null, null,
                false, null, null, null, [draft.Id]));
        using var patch = await client.PatchAsJsonAsync($"/api/decisions/drafts/{draft.Slug}",
            new { title = "Changed", parentDecisionIds = new[] { draft.Id + 1 } });

        Assert.Equal(HttpStatusCode.NotImplemented, put.StatusCode);
        Assert.Contains("not supported", (await put.Content.ReadFromJsonAsync<Dictionary<string, string>>())!["detail"]);
        Assert.Equal(HttpStatusCode.BadRequest, create.StatusCode);
        Assert.Contains("parentDecisionIds", (await create.Content.ReadFromJsonAsync<Dictionary<string, string[]>>())!.Keys);
        Assert.Equal(HttpStatusCode.BadRequest, patch.StatusCode);
        Assert.Contains("parentDecisionIds", (await patch.Content.ReadFromJsonAsync<Dictionary<string, string[]>>())!.Keys);
        Assert.Equal("Original", (await repository.GetAsync(draft.Slug, CancellationToken.None))!.Title);
        Assert.Single((await repository.ListAsync(12, new DecisionListQuery(null, 10), CancellationToken.None)).Items);

        using var clear = await client.PatchAsJsonAsync($"/api/decisions/drafts/{draft.Slug}",
            new { title = "Updated", parentDecisionIds = Array.Empty<int>() });
        Assert.Equal(HttpStatusCode.OK, clear.StatusCode);
        Assert.Equal("Updated", (await repository.GetAsync(draft.Slug, CancellationToken.None))!.Title);
    }

    [Theory]
    [MemberData(nameof(DraftMergePatchTests.Cases), MemberType = typeof(DraftMergePatchTests))]
    public async Task Draft_patch_preserves_clears_and_sets_fields_through_json(string _, string payload)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var create = await client.PostAsJsonAsync("/api/decisions/drafts", DraftMergePatchTests.Seed(), JsonOptions);
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var before = (await create.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;

        var response = await client.PatchAsync($"/api/decisions/drafts/{before.Slug}",
            new StringContent(payload, System.Text.Encoding.UTF8, "application/json"));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = (await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
        DraftMergePatchTests.AssertApplied(before, updated, payload);
        var reloaded = (await client.GetFromJsonAsync<DecisionDetailDto>($"/api/decisions/drafts/{before.Slug}", JsonOptions))!;
        DraftMergePatchTests.AssertApplied(before, reloaded, payload);
    }

    [Theory]
    [InlineData("{\"title\":[]}")]
    [InlineData("{\"contextSummary\":false}")]
    [InlineData("{\"reasoning\":{}}")]
    [InlineData("{\"riskLevel\":\"INVALID\"}")]
    [InlineData("{\"confidenceScore\":1.5}")]
    [InlineData("{\"plannedDecisionDate\":\"bad-date\"}")]
    public async Task Draft_patch_still_rejects_invalid_field_types(string payload)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var create = await client.PostAsJsonAsync("/api/decisions/drafts", DraftMergePatchTests.Seed(), JsonOptions);
        var before = (await create.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
        var response = await client.PatchAsync($"/api/decisions/drafts/{before.Slug}",
            new StringContent(payload, System.Text.Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var reloaded = (await client.GetFromJsonAsync<DecisionDetailDto>($"/api/decisions/drafts/{before.Slug}", JsonOptions))!;
        DraftMergePatchTests.AssertApplied(before, reloaded, "{}");
    }

    private sealed class DecisionApiFactory(bool authenticated, bool allowed = true) : WebApplicationFactory<Program>
    {
        protected override IHost CreateHost(IHostBuilder builder)
        {
            builder.ConfigureHostConfiguration(config => config.AddInMemoryCollection(
                new Dictionary<string, string?> { ["DECISION_SERVICE_STORAGE"] = "in-memory" }));
            return base.CreateHost(builder);
        }

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((context, config) =>
            {
                config.AddInMemoryCollection(
                    new Dictionary<string, string?>
                    {
                        ["DJANGO_JWT_SIGNING_KEY"] = "test-signing-key"
                    });
            });

            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IDecisionRepository>();
                services.RemoveAll<IDecisionAccessService>();
                services.AddSingleton<IDecisionRepository, InMemoryDecisionRepository>();
                services.AddSingleton<IDecisionAccessService>(new TestDecisionAccessService(authenticated, allowed));
            });
        }
    }

    private sealed class TestDecisionAccessService(bool authenticated, bool allowed) : IDecisionAccessService
    {
        public Task<DecisionAccessContext?> AuthorizeAsync(
            HttpRequest request,
            int? projectId,
            DecisionAccessAction action,
            CancellationToken cancellationToken
        )
        {
            if (!authenticated || string.IsNullOrWhiteSpace(request.Headers.Authorization))
            {
                return Task.FromResult<DecisionAccessContext?>(null);
            }

            return Task.FromResult<DecisionAccessContext?>(new DecisionAccessContext(
                allowed,
                42,
                "tester@example.com",
                false,
                projectId,
                7,
                "Organization Admin",
                2
            ));
        }
    }
}
