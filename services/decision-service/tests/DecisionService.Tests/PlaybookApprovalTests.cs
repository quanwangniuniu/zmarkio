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

// HTTP-level tests for the "always requires approval" playbook flow.
public sealed class PlaybookApprovalTests
{
    private const string Approver = "Organization Admin";
    private const string Editor = "Copywriter";
    private const int ApproverUserId = 42;
    private const int EditorUserId = 7;

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    [Fact]
    public async Task Editor_commit_waits_for_approval_and_only_an_approver_can_finish_it()
    {
        var decisions = new InMemoryDecisionRepository();
        var playbooks = new InMemoryPlaybookRepository();
        await using var approverFactory = new SharedFactory(Approver, ApproverUserId, decisions, playbooks);
        await using var editorFactory = new SharedFactory(Editor, EditorUserId, decisions, playbooks);
        using var approver = Client(approverFactory);
        using var editor = Client(editorFactory);

        var playbook = await CreatePlaybook(approver, alwaysRequiresApproval: true);
        var draft = await CreateDraft(editor, playbook.Id);

        var submitted = await editor.PostAsync($"/api/decisions/{draft.Slug}/commit", null);
        var resubmitted = await editor.PostAsync($"/api/decisions/{draft.Slug}/commit", null);
        var editorApproves = await editor.PostAsync($"/api/decisions/{draft.Slug}/approve", null);
        var approved = await approver.PostAsync($"/api/decisions/{draft.Slug}/approve", null);

        Assert.Equal(HttpStatusCode.OK, submitted.StatusCode);
        Assert.Equal(DecisionStatus.AWAITING_APPROVAL, (await Read(submitted)).Status);
        Assert.Equal(HttpStatusCode.BadRequest, resubmitted.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, editorApproves.StatusCode);
        Assert.Equal(HttpStatusCode.OK, approved.StatusCode);
        Assert.Equal(DecisionStatus.COMMITTED, (await Read(approved)).Status);
    }

    [Fact]
    public async Task Approver_cannot_skip_the_submit_step_for_an_approval_playbook()
    {
        var decisions = new InMemoryDecisionRepository();
        var playbooks = new InMemoryPlaybookRepository();
        await using var factory = new SharedFactory(Approver, ApproverUserId, decisions, playbooks);
        using var approver = Client(factory);

        var playbook = await CreatePlaybook(approver, alwaysRequiresApproval: true);
        var draft = await CreateDraft(approver, playbook.Id);

        var response = await approver.PostAsync($"/api/decisions/{draft.Slug}/approve", null);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Playbook_without_the_approval_flag_still_commits_directly()
    {
        var decisions = new InMemoryDecisionRepository();
        var playbooks = new InMemoryPlaybookRepository();
        await using var approverFactory = new SharedFactory(Approver, ApproverUserId, decisions, playbooks);
        await using var editorFactory = new SharedFactory(Editor, EditorUserId, decisions, playbooks);
        using var approver = Client(approverFactory);
        using var editor = Client(editorFactory);

        var playbook = await CreatePlaybook(approver, alwaysRequiresApproval: false);
        var draft = await CreateDraft(editor, playbook.Id);

        var response = await editor.PostAsync($"/api/decisions/{draft.Slug}/commit", null);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(DecisionStatus.COMMITTED, (await Read(response)).Status);
    }

    [Fact]
    public async Task Required_signals_are_checked_before_a_decision_is_submitted_for_approval()
    {
        var decisions = new InMemoryDecisionRepository();
        var playbooks = new InMemoryPlaybookRepository();
        await using var approverFactory = new SharedFactory(Approver, ApproverUserId, decisions, playbooks);
        await using var editorFactory = new SharedFactory(Editor, EditorUserId, decisions, playbooks);
        using var approver = Client(approverFactory);
        using var editor = Client(editorFactory);

        var playbook = await CreatePlaybook(approver, alwaysRequiresApproval: true);
        var draft = await CreateDraft(editor, playbook.Id, withSignal: false);

        var response = await editor.PostAsync($"/api/decisions/{draft.Slug}/commit", null);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>(JsonOptions);
        Assert.Contains("required_signals", errors!.Keys);
    }

    [Fact]
    public async Task Submitter_cannot_approve_their_own_decision()
    {
        var decisions = new InMemoryDecisionRepository();
        var playbooks = new InMemoryPlaybookRepository();
        await using var factory = new SharedFactory(Approver, ApproverUserId, decisions, playbooks);
        using var approver = Client(factory);

        var playbook = await CreatePlaybook(approver, alwaysRequiresApproval: true);
        var draft = await CreateDraft(approver, playbook.Id);

        var submitted = await approver.PostAsync($"/api/decisions/{draft.Slug}/commit", null);
        var selfApproval = await approver.PostAsync($"/api/decisions/{draft.Slug}/approve", null);

        Assert.Equal(DecisionStatus.AWAITING_APPROVAL, (await Read(submitted)).Status);
        Assert.Equal(HttpStatusCode.Forbidden, selfApproval.StatusCode);
    }

    private static HttpClient Client(WebApplicationFactory<Program> factory)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        return client;
    }

    private static async Task<DecisionActionResponse> Read(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<DecisionActionResponse>(JsonOptions))!;

    private static async Task<DecisionPlaybookDto> CreatePlaybook(HttpClient client, bool alwaysRequiresApproval)
    {
        var response = await client.PostAsJsonAsync("/api/decisions/playbooks", new Dictionary<string, object?>
        {
            ["name"] = "Budget change",
            ["topic"] = "budget",
            ["defaultRiskLevel"] = 0,
            ["alwaysRequiresApproval"] = alwaysRequiresApproval,
            ["requiredSignals"] = new[] { new { metric = "CTR", period = "LAST_7_DAYS" } },
        });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<DecisionPlaybookDto>(JsonOptions))!;
    }

    private static async Task<DecisionDetailDto> CreateDraft(HttpClient client, int playbookId, bool withSignal = true)
    {
        var body = new Dictionary<string, object?> { ["title"] = "Move budget", ["playbookId"] = playbookId };
        if (withSignal)
        {
            body["signals"] = new[] { new { metric = "CTR", movement = "DOWN", period = "LAST_7_DAYS" } };
        }

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", body);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
    }

    // Both factories share the same repositories, so an Editor and an Approver see the same data.
    private sealed class SharedFactory(string role, int userId, IDecisionRepository decisions, IPlaybookRepository playbooks)
        : WebApplicationFactory<Program>
    {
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
                services.AddSingleton(decisions);
                services.AddSingleton(playbooks);
                services.AddSingleton<IDecisionAccessService>(new RoleAccessService(role, userId));
            });
        }
    }

    // Uses the real permission policy, so Editors get Edit/View but not Approve.
    private sealed class RoleAccessService(string role, int userId) : IDecisionAccessService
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
                userId,
                "tester@example.com",
                false,
                projectId,
                7,
                role,
                DecisionPermissionPolicy.RoleLevel(role)));
        }
    }
}
