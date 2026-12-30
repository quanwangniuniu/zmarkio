using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using DecisionService.Decisions;
using DecisionService.Playbooks;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

namespace DecisionService.Tests;

// HTTP-level tests for playbooks: permissions, route ordering, prefill, archive and the commit check.
public sealed class PlaybookApiTests
{
    private const string Approver = "Organization Admin";
    private const string Editor = "Copywriter";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    [Fact]
    public async Task Playbooks_route_is_not_captured_by_the_decision_lookup_route()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);

        var response = await client.GetAsync("/api/decisions/playbooks");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<PlaybookListResponse>(JsonOptions);
        Assert.NotNull(body);
        Assert.Empty(body!.Items);
    }

    [Fact]
    public async Task Editor_can_list_playbooks_but_cannot_create_update_or_archive_them()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var approver = Client(factory);
        var created = await CreatePlaybook(approver, "Managed by approver");

        await using var editorFactory = new PlaybookApiFactory(Editor, factory.Playbooks);
        using var editor = Client(editorFactory);

        Assert.Equal(HttpStatusCode.OK, (await editor.GetAsync("/api/decisions/playbooks")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await editor.PostAsJsonAsync("/api/decisions/playbooks", PlaybookBody("Nope"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await editor.PutAsJsonAsync($"/api/decisions/playbooks/{created.Id}", PlaybookBody("Nope"))).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await editor.PostAsync($"/api/decisions/playbooks/{created.Id}/archive", null)).StatusCode);
    }

    [Fact]
    public async Task Approver_creates_updates_and_archives_a_playbook()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);

        var createResponse = await client.PostAsJsonAsync("/api/decisions/playbooks", PlaybookBody("Budget shift"));
        Assert.Equal(HttpStatusCode.Created, createResponse.StatusCode);
        var created = (await createResponse.Content.ReadFromJsonAsync<DecisionPlaybookDto>(JsonOptions))!;

        var updateResponse = await client.PutAsJsonAsync($"/api/decisions/playbooks/{created.Id}", PlaybookBody("Budget shift v2"));
        var archiveResponse = await client.PostAsync($"/api/decisions/playbooks/{created.Id}/archive", null);

        Assert.Equal(HttpStatusCode.OK, updateResponse.StatusCode);
        Assert.Equal("Budget shift v2", (await updateResponse.Content.ReadFromJsonAsync<DecisionPlaybookDto>(JsonOptions))!.Name);
        Assert.Equal(HttpStatusCode.OK, archiveResponse.StatusCode);
        Assert.NotNull((await archiveResponse.Content.ReadFromJsonAsync<DecisionPlaybookDto>(JsonOptions))!.ArchivedAt);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/decisions/playbooks/9999")).StatusCode);
    }

    [Fact]
    public async Task Creating_a_playbook_without_a_name_returns_a_name_error()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);

        var response = await client.PostAsJsonAsync("/api/decisions/playbooks", PlaybookBody("  "));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>(JsonOptions);
        Assert.True(errors!.ContainsKey("name"));
    }

    [Fact]
    public async Task Draft_from_a_playbook_is_prefilled_and_client_values_win()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);
        var playbook = await CreatePlaybook(client, "Prefill source");

        var prefilled = await CreateDraft(client, new Dictionary<string, object?> { ["title"] = "Prefilled", ["playbookId"] = playbook.Id });
        var overridden = await CreateDraft(client, new Dictionary<string, object?>
        {
            ["title"] = "Overridden",
            ["playbookId"] = playbook.Id,
            ["topic"] = "pricing",
            ["riskLevel"] = 0,
            ["reasoning"] = "My own reasoning",
        });

        Assert.Equal(playbook.Id, prefilled.PlaybookId);
        Assert.Equal("budget", prefilled.Topic);
        Assert.Equal(DecisionRiskLevel.HIGH, prefilled.RiskLevel);
        Assert.Equal("Why move budget?", prefilled.Reasoning);
        Assert.Equal(["Shift", "Hold"], prefilled.Options.Select(option => option.Text));

        Assert.Equal("pricing", overridden.Topic);
        Assert.Equal(DecisionRiskLevel.LOW, overridden.RiskLevel);
        Assert.Equal("My own reasoning", overridden.Reasoning);
    }

    [Fact]
    public async Task Draft_cannot_use_an_archived_or_unknown_playbook_but_old_decisions_keep_the_link()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);
        var playbook = await CreatePlaybook(client, "Soon archived");
        var existing = await CreateDraft(client, new Dictionary<string, object?> { ["title"] = "Before archive", ["playbookId"] = playbook.Id });

        await client.PostAsync($"/api/decisions/playbooks/{playbook.Id}/archive", null);
        var afterArchive = await client.PostAsJsonAsync("/api/decisions/drafts", new Dictionary<string, object?> { ["title"] = "After archive", ["playbookId"] = playbook.Id });
        var unknown = await client.PostAsJsonAsync("/api/decisions/drafts", new Dictionary<string, object?> { ["title"] = "Unknown", ["playbookId"] = 9999 });

        Assert.Equal(HttpStatusCode.BadRequest, afterArchive.StatusCode);
        Assert.True((await afterArchive.Content.ReadFromJsonAsync<Dictionary<string, string[]>>(JsonOptions))!.ContainsKey("playbook_id"));
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        var reloaded = await client.GetFromJsonAsync<DecisionDetailDto>($"/api/decisions/drafts/{existing.Slug}", JsonOptions);
        Assert.Equal(playbook.Id, reloaded!.PlaybookId);
    }

    [Fact]
    public async Task Commit_is_rejected_until_every_required_signal_is_present()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);
        var playbook = await CreatePlaybook(client, "Needs CTR");

        var missing = await CreateDraft(client, new Dictionary<string, object?> { ["title"] = "No signals", ["playbookId"] = playbook.Id });
        var complete = await CreateDraft(client, new Dictionary<string, object?>
        {
            ["title"] = "Has the signal",
            ["playbookId"] = playbook.Id,
            // Matching ignores case and surrounding spaces.
            ["signals"] = new[] { new { metric = " ctr ", movement = "DOWN", period = "last_7_days" } },
        });
        var unrelated = await CreateDraft(client, new Dictionary<string, object?> { ["title"] = "Not from a playbook" });

        var rejected = await client.PostAsync($"/api/decisions/{missing.Slug}/commit", null);
        var accepted = await client.PostAsync($"/api/decisions/{complete.Slug}/commit", null);
        var ungoverned = await client.PostAsync($"/api/decisions/{unrelated.Slug}/commit", null);

        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        var errors = await rejected.Content.ReadFromJsonAsync<Dictionary<string, string[]>>(JsonOptions);
        Assert.Equal("CTR (LAST_7_DAYS)", Assert.Single(errors!["required_signals"]));
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
        Assert.Equal(HttpStatusCode.OK, ungoverned.StatusCode);
    }

    [Fact]
    public async Task Usage_endpoint_lists_a_playbook_that_has_no_decisions_with_zero_counts()
    {
        await using var factory = new PlaybookApiFactory(Approver);
        using var client = Client(factory);
        var playbook = await CreatePlaybook(client, "Never used");

        var usage = await client.GetFromJsonAsync<List<PlaybookUsageDto>>("/api/decisions/playbooks/usage", JsonOptions);

        var row = Assert.Single(usage!, item => item.PlaybookId == playbook.Id);
        Assert.Equal(0, row.DecisionCount);
    }

    private static HttpClient Client(WebApplicationFactory<Program> factory)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        return client;
    }

    // Enums are sent as numbers on purpose: 2 = HIGH, 0 = LOW (works with or without a string enum converter).
    private static Dictionary<string, object?> PlaybookBody(string name) => new()
    {
        ["name"] = name,
        ["topic"] = "budget",
        ["defaultRiskLevel"] = 2,
        ["reasoningPrompt"] = "Why move budget?",
        ["alwaysRequiresApproval"] = false,
        ["options"] = new[] { new { text = "Hold", order = 2 }, new { text = "Shift", order = 1 } },
        ["requiredSignals"] = new[] { new { metric = "CTR", period = "LAST_7_DAYS" } },
    };

    private static async Task<DecisionPlaybookDto> CreatePlaybook(HttpClient client, string name)
    {
        var response = await client.PostAsJsonAsync("/api/decisions/playbooks", PlaybookBody(name));
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<DecisionPlaybookDto>(JsonOptions))!;
    }

    private static async Task<DecisionDetailDto> CreateDraft(HttpClient client, Dictionary<string, object?> body)
    {
        var response = await client.PostAsJsonAsync("/api/decisions/drafts", body);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
    }

    private sealed class PlaybookApiFactory(string role, IPlaybookRepository? sharedPlaybooks = null) : WebApplicationFactory<Program>
    {
        // Lets a second factory (a different role) see the playbooks created through the first one.
        public IPlaybookRepository Playbooks { get; } = sharedPlaybooks ?? new InMemoryPlaybookRepository();

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((context, config) =>
            {
                config.AddInMemoryCollection(new Dictionary<string, string?> { ["DJANGO_JWT_SIGNING_KEY"] = "test-signing-key" });
            });

            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IDecisionRepository>();
                services.RemoveAll<IPlaybookRepository>();
                services.RemoveAll<IDecisionAccessService>();
                services.AddSingleton<IDecisionRepository, InMemoryDecisionRepository>();
                services.AddSingleton(Playbooks);
                services.AddSingleton<IDecisionAccessService>(new RoleAccessService(role));
            });
        }
    }

    // Uses the real permission policy, so Editors get Edit/View but not Approve.
    private sealed class RoleAccessService(string role) : IDecisionAccessService
    {
        public Task<DecisionAccessContext?> AuthorizeAsync(
            HttpRequest request,
            int? projectId,
            DecisionAccessAction action,
            CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(request.Headers.Authorization))
            {
                return Task.FromResult<DecisionAccessContext?>(null);
            }

            return Task.FromResult<DecisionAccessContext?>(new DecisionAccessContext(
                DecisionPermissionPolicy.IsAllowed(role, action),
                42,
                "tester@example.com",
                false,
                projectId,
                7,
                role,
                DecisionPermissionPolicy.RoleLevel(role)));
        }
    }
}