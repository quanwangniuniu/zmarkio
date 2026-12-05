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

    private static readonly string CampaignTitle = string.Concat(Enumerable.Repeat(
        "Move spring campaign budget from Meta to TikTok after CPA rose 18% week over week; ", 4));

    private static readonly string CampaignOptionText = string.Concat(Enumerable.Repeat(
        "Pause the two lowest-ROAS Meta ad sets and move their remaining daily budget to the TikTok spark ads that beat target CPA last week. ", 9));

    private const string CampaignTopic = "spring_campaign_budget_shift_from_meta_to_tiktok_after_cpa_rose_18_percent";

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
            4,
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

    [Theory]
    [InlineData(0)]
    [InlineData(6)]
    public async Task Draft_create_rejects_confidence_outside_1_to_5(int confidence)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { confidenceScore = confidence });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Confidence must be between 1 and 5.", Assert.Single(errors!["confidenceScore"]));
        Assert.Single(errors);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(5)]
    public async Task Draft_create_accepts_confidence_at_boundaries(int confidence)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { confidenceScore = confidence });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Draft_create_rejects_title_longer_than_255()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { title = CampaignTitle[..256] });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Title must be 255 characters or fewer.", Assert.Single(errors!["title"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_create_accepts_title_of_255()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { title = CampaignTitle[..255] });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task Draft_create_rejects_empty_option_text(string text)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new
        {
            options = new[] { new { text, isSelected = false, order = 1 } },
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Option text cannot be empty.", Assert.Single(errors!["options"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_create_rejects_option_text_longer_than_1000()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new
        {
            options = new[] { new { text = CampaignOptionText[..1001], isSelected = false, order = 1 } },
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Option text must be 1000 characters or fewer.", Assert.Single(errors!["options"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_create_accepts_option_text_of_1000()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new
        {
            options = new[] { new { text = CampaignOptionText[..1000], isSelected = false, order = 1 } },
        });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Draft_create_rejects_duplicate_option_order()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new
        {
            options = new[]
            {
                new { text = "Shift 20% of Meta budget to TikTok", isSelected = false, order = 1 },
                new { text = "Keep the current Meta and TikTok split", isSelected = false, order = 1 },
            },
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Option order must be unique.", Assert.Single(errors!["options"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_create_accepts_distinct_option_orders()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new
        {
            options = new[]
            {
                new { text = "Shift 20% of Meta budget to TikTok", isSelected = false, order = 1 },
                new { text = "Keep the current Meta and TikTok split", isSelected = false, order = 2 },
            },
        });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Draft_create_rejects_topic_longer_than_64()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { topic = CampaignTopic[..65] });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Topic must be 64 characters or fewer.", Assert.Single(errors!["topic"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_create_accepts_topic_of_64()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { topic = CampaignTopic[..64] });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
    }

    [Fact]
    public async Task Draft_create_rejects_topic_with_invalid_characters()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { topic = "budget shift" });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Topic can only contain lowercase letters, numbers, hyphens and underscores.", Assert.Single(errors!["topic"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_create_accepts_topic_after_normalisation()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { topic = "  Budget_Shift  " });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var decision = await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);
        Assert.Equal("budget_shift", decision!.Topic);
    }

    [Fact]
    public async Task Draft_patch_rejects_confidence_outside_1_to_5()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var slug = await CreateDraftSlugAsync(client);

        var response = await client.PatchAsJsonAsync($"/api/decisions/drafts/{slug}", new { confidenceScore = 6 });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Confidence must be between 1 and 5.", Assert.Single(errors!["confidenceScore"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_patch_rejects_title_longer_than_255()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var slug = await CreateDraftSlugAsync(client);

        var response = await client.PatchAsJsonAsync($"/api/decisions/drafts/{slug}", new { title = CampaignTitle[..256] });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Title must be 255 characters or fewer.", Assert.Single(errors!["title"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_patch_rejects_empty_option_text()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var slug = await CreateDraftSlugAsync(client);

        var response = await client.PatchAsJsonAsync($"/api/decisions/drafts/{slug}", new
        {
            options = new[] { new { text = "   ", isSelected = false, order = 1 } },
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Option text cannot be empty.", Assert.Single(errors!["options"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_patch_rejects_topic_with_invalid_characters()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var slug = await CreateDraftSlugAsync(client);

        var response = await client.PatchAsJsonAsync($"/api/decisions/drafts/{slug}", new { topic = "budget shift" });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Topic can only contain lowercase letters, numbers, hyphens and underscores.", Assert.Single(errors!["topic"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Draft_patch_skips_validation_for_omitted_fields()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var slug = await CreateDraftSlugAsync(client);

        var response = await client.PatchAsJsonAsync($"/api/decisions/drafts/{slug}", new { reasoning = "CPA on Meta rose 18% week over week." });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Decision_patch_rejects_confidence_outside_1_to_5()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var slug = await CreateDraftSlugAsync(client);

        var response = await client.PatchAsJsonAsync($"/api/decisions/{slug}", new { confidenceScore = 6 });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Confidence must be between 1 and 5.", Assert.Single(errors!["confidenceScore"]));
        Assert.Single(errors);
    }

    [Fact]
    public async Task Topic_label_create_builds_a_valid_key_from_the_name()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString("Budget Shift")}", new { title = "Budget Shift" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Equal("budget-shift", label!.Topic);
        Assert.Equal("Budget Shift", label.Title);
    }

    [Theory]
    [InlineData("!!!", "^topic-[0-9a-f]{8}$")]
    [InlineData("2024", "^topic-2024$")]
    [InlineData("Café Q3", "^cafe-q3$")]
    [InlineData("R&D / Ops", "^rd-ops$")]
    public async Task Topic_label_create_follows_the_backend_slug_convention(string name, string pattern)
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString(name)}", new { title = name });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Matches(pattern, label!.Topic);
        Assert.Equal(name, label.Title);
    }

    [Fact]
    public async Task Topic_label_create_keeps_long_keys_within_the_limit()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        var name = new string('a', 70);

        var response = await client.PostAsJsonAsync($"/api/decisions/topic-labels/{name}", new { title = name });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Matches("^[a-z0-9_-]+$", label!.Topic);
        Assert.True(label.Topic.Length <= 64);
    }

    [Fact]
    public async Task Topic_label_create_adds_a_counter_when_the_key_is_taken()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        await SeedDecisionWithTopicAsync(factory, "budget-shift");

        var response = await client.PostAsJsonAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString("Budget Shift")}", new { title = "Budget Shift" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Equal("budget-shift-1", label!.Topic);
    }

    [Fact]
    public async Task Topic_label_create_reuses_a_topic_saved_before_the_key_rule()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        await SeedDecisionWithTopicAsync(factory, "budget shift");

        var response = await client.PostAsJsonAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString("Budget Shift")}", new { title = "Budget Shift" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Equal("budget shift", label!.Topic);
    }

    [Fact]
    public async Task Topic_label_create_does_not_take_over_an_existing_valid_key()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        // An existing topic whose key is "pricing" but whose name is no longer "Pricing" (e.g. renamed).
        await SeedDecisionWithTopicAsync(factory, "pricing");

        var response = await client.PostAsJsonAsync("/api/decisions/topic-labels/Pricing", new { title = "Pricing" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Equal("pricing-1", label!.Topic);
    }

    [Fact]
    public async Task Topic_label_rename_accepts_a_topic_saved_before_the_key_rule()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        await SeedDecisionWithTopicAsync(factory, "budget shift");

        var response = await client.PatchAsJsonAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString("budget shift")}", new { title = "Budget Moves" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var label = await response.Content.ReadFromJsonAsync<DecisionTopicLabelResponse>();
        Assert.Equal("budget shift", label!.Topic);
        Assert.Equal("Budget Moves", label.Title);
    }

    [Fact]
    public async Task Topic_label_delete_skips_the_key_rule_for_a_topic_saved_before_it()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        await SeedDecisionWithTopicAsync(factory, "budget shift");

        var response = await client.DeleteAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString("budget shift")}");

        // The topic still has a decision, so the delete is refused for that reason, not for the key format.
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<Dictionary<string, string>>();
        Assert.Equal("Only empty topics can be deleted.", body!["detail"]);
    }

    [Fact]
    public async Task Draft_create_accepts_a_topic_saved_before_the_key_rule()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        await SeedDecisionWithTopicAsync(factory, "budget shift");

        var response = await client.PostAsJsonAsync("/api/decisions/drafts", new { topic = "budget shift" });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var decision = await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);
        Assert.Equal("budget shift", decision!.Topic);
    }

    // Writes through the repository, which does not validate, to stand in for data saved before the key rule.
    private static Task<DecisionDetailDto> SeedDecisionWithTopicAsync(DecisionApiFactory factory, string topic) =>
        factory.Services.GetRequiredService<IDecisionRepository>().CreateAsync(12, 1,
            new CreateDecisionDraftRequest("Seeded", null, null, null, null, topic, false, null, null, null, null),
            CancellationToken.None);

    [Fact]
    public async Task Topic_label_upsert_accepts_valid_topic()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.PostAsJsonAsync("/api/decisions/topic-labels/budget_shift", new { title = "Budget Shift" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Topic_label_delete_rejects_topic_with_invalid_characters()
    {
        await using var factory = new DecisionApiFactory(authenticated: true);
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", "test-token");
        client.DefaultRequestHeaders.Add("x-project-id", "12");

        var response = await client.DeleteAsync($"/api/decisions/topic-labels/{Uri.EscapeDataString("budget shift")}");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>();
        Assert.Equal("Topic can only contain lowercase letters, numbers, hyphens and underscores.", Assert.Single(errors!["topic"]));
        Assert.Single(errors);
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

    private static async Task<string> CreateDraftSlugAsync(HttpClient client)
    {
        var created = await client.PostAsJsonAsync("/api/decisions/drafts", new { title = "Shift spring budget to TikTok" });
        var decision = await created.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);
        return decision!.Slug;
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
                services.AddSingleton<IDecisionRepository, InMemoryDecisionRepository>();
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
