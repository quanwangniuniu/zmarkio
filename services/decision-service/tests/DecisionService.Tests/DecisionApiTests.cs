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
    public async Task Signal_patch_merges_fields_clears_values_and_validates_choices()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var draft = await client.PostAsJsonAsync("/api/decisions/drafts", new { title = "Signal patch" });
        Assert.Equal(HttpStatusCode.Created, draft.StatusCode);
        var decision = (await draft.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
        var signalsUrl = $"/api/decisions/{decision.Id}/signals";
        var create = await client.PostAsJsonAsync(signalsUrl, new DecisionSignalInput(
            "ROAS", "SHARP_DECREASE", "LAST_3_DAYS", "PREVIOUS_PERIOD",
            "CHANNEL", "Search", 0m, "PERCENT", "Reviewer override"));
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var signal = (await create.Content.ReadFromJsonAsync<DecisionSignalDto>(JsonOptions))!;
        var signalUrl = $"{signalsUrl}/{signal.Id}";

        var partial = await client.PatchAsJsonAsync(signalUrl, new { period = "LAST_7_DAYS" });
        Assert.Equal(HttpStatusCode.OK, partial.StatusCode);
        var updated = (await partial.Content.ReadFromJsonAsync<DecisionSignalDto>(JsonOptions))!;
        Assert.Equal("Reviewer override", updated.DisplayText);
        Assert.Equal("ROAS", updated.Metric);
        Assert.Equal(0m, updated.DeltaValue);

        foreach (var field in new[] { "metric", "movement", "period", "comparison" })
        {
            var invalid = await client.PatchAsJsonAsync(signalUrl, new Dictionary<string, string> { [field] = "INVALID" });
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }

        var clear = await client.PatchAsJsonAsync(signalUrl, new
        {
            scopeType = (string?)null,
            scopeValue = (string?)null,
            deltaValue = (decimal?)null,
            deltaUnit = (string?)null,
            displayTextOverride = (string?)null,
        });
        Assert.Equal(HttpStatusCode.OK, clear.StatusCode);
        var cleared = (await clear.Content.ReadFromJsonAsync<DecisionSignalDto>(JsonOptions))!;
        Assert.Null(cleared.ScopeType);
        Assert.Null(cleared.ScopeValue);
        Assert.Null(cleared.DeltaValue);
        Assert.Null(cleared.DeltaUnit);
        Assert.Null(cleared.DisplayTextOverride);
        Assert.Equal("ROAS · Sharp decrease · Last 7 days · vs previous period", cleared.DisplayText);
    }

    [Fact]
    public async Task Signal_period_patch_preserves_all_other_fields_and_regenerates_description()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var draft = await client.PostAsJsonAsync("/api/decisions/drafts", new { title = "Period patch" });
        draft.EnsureSuccessStatusCode();
        var decision = (await draft.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
        var signalsUrl = $"/api/decisions/{decision.Id}/signals";
        var create = await client.PostAsJsonAsync(signalsUrl, new DecisionSignalInput(
            "ROAS", "SHARP_DECREASE", "LAST_3_DAYS", "PREVIOUS_PERIOD",
            "CHANNEL", "Search", 0m, "PERCENT", null));
        create.EnsureSuccessStatusCode();
        var signal = (await create.Content.ReadFromJsonAsync<DecisionSignalDto>(JsonOptions))!;
        var signalUrl = $"{signalsUrl}/{signal.Id}";

        // A number encoded as a string was accepted by JsonSerializerDefaults.Web.
        foreach (var payload in new[]
        {
            """{"peroid":"LAST_7_DAYS"}""",
            """{"period":"LAST_7_DAYS","Period":"LAST_14_DAYS"}""",
            """{"period":7}""",
            """{"scopeValue":false}""",
            """{"deltaValue":"0"}""",
            """{"deltaValue":1e100}""",
            """{"displayTextOverride":{}}""",
        })
        {
            using var content = new StringContent(payload, System.Text.Encoding.UTF8, "application/json");
            using var invalid = await client.PatchAsync(signalUrl, content);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }

        var partial = await client.PatchAsJsonAsync(signalUrl, new { period = "LAST_7_DAYS" });
        partial.EnsureSuccessStatusCode();
        var updated = (await partial.Content.ReadFromJsonAsync<DecisionSignalDto>(JsonOptions))!;
        Assert.Equal(signal with
        {
            Period = "LAST_7_DAYS",
            UpdatedAt = updated.UpdatedAt,
            DisplayText = "ROAS · Sharp decrease · Last 7 days · vs previous period · CHANNEL: Search · 0 PERCENT",
        }, updated);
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
        Assert.Single((await repository.ListAsync(12, null, 10, 0, CancellationToken.None)).Items);

        using var clear = await client.PatchAsJsonAsync($"/api/decisions/drafts/{draft.Slug}",
            new { title = "Updated", parentDecisionIds = Array.Empty<int>() });
        Assert.Equal(HttpStatusCode.OK, clear.StatusCode);
        Assert.Equal("Updated", (await repository.GetAsync(draft.Slug, CancellationToken.None))!.Title);
    }

    private sealed class DecisionApiFactory(bool authenticated) : WebApplicationFactory<Program>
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
                services.AddSingleton<IDecisionRepository>(new InMemoryDecisionRepository(new()
                {
                    ["metric"] = new() { ["ROAS"] = "ROAS" },
                    ["movement"] = new() { ["SHARP_DECREASE"] = "Sharp decrease" },
                    ["period"] = new() { ["LAST_3_DAYS"] = "Last 3 days", ["LAST_7_DAYS"] = "Last 7 days" },
                    ["comparison"] = new() { ["PREVIOUS_PERIOD"] = "vs previous period" },
                }));
                services.AddSingleton<IDecisionAccessService>(new TestDecisionAccessService(authenticated));
            });
        }
    }

    private sealed class TestDecisionAccessService(bool authenticated) : IDecisionAccessService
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
                true,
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
