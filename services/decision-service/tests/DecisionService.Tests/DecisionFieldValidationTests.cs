using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using DecisionService.Decisions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Xunit;

namespace DecisionService.Tests;

public sealed class DecisionFieldValidationTests : IDisposable
{
    private const string ConfidenceError = "Confidence must be between 1 and 5.";
    private const string TitleError = "Title must be 255 characters or fewer.";
    private const string BlankOptionError = "Option text cannot be empty.";
    private const string LongOptionError = "Option text must be 1000 characters or fewer.";
    private const string OptionOrderError = "Option order must be unique.";
    private const string TopicError = "Topic must be 64 characters or fewer and use only letters, numbers, hyphens and underscores.";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    private readonly DecisionFieldValidationFactory factory = new();

    public void Dispose() => factory.Dispose();

    // Payload, field in the { field: [message] } error, error message.
    public static TheoryData<string, string, string> InvalidFields => new()
    {
        { """{"confidenceScore":0}""", "confidenceScore", ConfidenceError },
        { """{"confidenceScore":6}""", "confidenceScore", ConfidenceError },
        { $$"""{"title":"{{new string('x', 256)}}"}""", "title", TitleError },
        { """{"options":[{"text":"","isSelected":false,"order":0}]}""", "options", BlankOptionError },
        { """{"options":[{"text":"   ","isSelected":false,"order":0}]}""", "options", BlankOptionError },
        { $$"""{"options":[{"text":"{{new string('x', 1001)}}","isSelected":false,"order":0}]}""", "options", LongOptionError },
        { """{"options":[{"text":"Shift budget","isSelected":false,"order":1},{"text":"Keep split","isSelected":false,"order":1}]}""", "options", OptionOrderError },
        { $$"""{"topic":"{{new string('x', 65)}}"}""", "topic", TopicError },
        { """{"topic":"budget shift"}""", "topic", TopicError },
        { """{"topic":"budget.shift"}""", "topic", TopicError },
    };

    public static TheoryData<string> FieldsAtTheLimits => new()
    {
        """{"confidenceScore":1}""",
        """{"confidenceScore":5}""",
        $$"""{"title":"{{new string('x', 255)}}"}""",
        $$"""{"options":[{"text":"{{new string('x', 1000)}}","isSelected":false,"order":0}]}""",
        """{"options":[{"text":"Shift budget","isSelected":false,"order":1},{"text":"Keep split","isSelected":false,"order":2}]}""",
        $$"""{"topic":"{{new string('x', 64)}}"}""",
        """{"topic":"budget-shift_2"}""",
    };

    [Theory]
    [MemberData(nameof(InvalidFields))]
    public async Task Create_rejects_invalid_fields_without_saving(string payload, string key, string message)
    {
        using var client = Client();

        var response = await client.PostAsync("/api/decisions/drafts", Json(payload));

        await AssertFieldError(response, key, message);
        var list = await client.GetFromJsonAsync<DecisionListResponse>("/api/decisions?project_id=12", JsonOptions);
        Assert.Empty(list!.Items);
    }

    [Theory]
    [MemberData(nameof(InvalidFields))]
    public async Task Patch_rejects_invalid_fields_without_saving(string payload, string key, string message)
    {
        var draft = await CreateDraft();
        using var client = Client();

        var draftPatch = await client.PatchAsync($"/api/decisions/drafts/{draft.Slug}", Json(payload));
        var decisionPatch = await client.PatchAsync($"/api/decisions/{draft.Slug}", Json(payload));

        await AssertFieldError(draftPatch, key, message);
        await AssertFieldError(decisionPatch, key, message);
        await AssertUnchanged(draft);
    }

    [Theory]
    [MemberData(nameof(FieldsAtTheLimits))]
    public async Task Create_and_patch_accept_values_at_the_limits(string payload)
    {
        var draft = await CreateDraft();
        using var client = Client();

        var create = await client.PostAsync("/api/decisions/drafts", Json(payload));
        var patch = await client.PatchAsync($"/api/decisions/drafts/{draft.Slug}", Json(payload));

        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
    }

    [Fact]
    public async Task Topic_is_checked_after_trimming_and_lowercasing()
    {
        using var client = Client();

        var response = await client.PostAsync("/api/decisions/drafts", Json("""{"topic":"  Budget_Shift  "}"""));

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var created = await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions);
        Assert.Equal("budget_shift", created!.Topic);
    }

    public static TheoryData<string> InvalidTopicKeys => new()
    {
        "budget shift",
        "budget.shift",
        new string('x', 65),
    };

    [Theory]
    [MemberData(nameof(InvalidTopicKeys))]
    public async Task Topic_label_create_rejects_invalid_topic_keys(string topic)
    {
        using var client = Client();
        var path = $"/api/decisions/topic-labels/{Uri.EscapeDataString(topic)}";

        var create = await client.PostAsJsonAsync(path, new { title = "Budget shift" });

        await AssertFieldError(create, "topic", TopicError);
    }

    [Fact]
    public async Task Topic_label_rename_and_delete_accept_keys_saved_before_the_rule()
    {
        using var client = Client();
        var path = $"/api/decisions/topic-labels/{Uri.EscapeDataString("budget shift")}";

        var rename = await client.PatchAsJsonAsync(path, new { title = "Budget shift" });
        var delete = await client.DeleteAsync(path);

        Assert.Equal(HttpStatusCode.OK, rename.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
    }

    [Fact]
    public async Task Topic_label_routes_accept_a_valid_topic_key()
    {
        using var client = Client();

        var create = await client.PostAsJsonAsync("/api/decisions/topic-labels/budget-shift", new { title = "Budget shift" });
        var delete = await client.DeleteAsync("/api/decisions/topic-labels/budget-shift");

        Assert.Equal(HttpStatusCode.OK, create.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
    }

    private static async Task AssertFieldError(HttpResponseMessage response, string key, string message)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var errors = (await response.Content.ReadFromJsonAsync<Dictionary<string, string[]>>(JsonOptions))!;
        Assert.Equal(message, Assert.Single(Assert.Contains(key, errors)));
        Assert.Single(errors);
    }

    private async Task<DecisionDetailDto> CreateDraft()
    {
        using var client = Client();
        var response = await client.PostAsync("/api/decisions/drafts", Json(
            """
            {
              "title": "Original title",
              "confidenceScore": 3,
              "topic": "general",
              "options": [{"text":"Original option","isSelected":true,"order":0}]
            }
            """));
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;
    }

    private async Task AssertUnchanged(DecisionDetailDto draft)
    {
        using var client = Client();
        var current = (await client.GetFromJsonAsync<DecisionDetailDto>($"/api/decisions/drafts/{draft.Slug}", JsonOptions))!;
        Assert.Equal(draft.LastEditedAt, current.LastEditedAt);
        Assert.Equal("Original title", current.Title);
        Assert.Equal(3, current.ConfidenceScore);
        Assert.Equal("general", current.Topic);
        Assert.Equal("Original option", Assert.Single(current.Options).Text);
    }

    private HttpClient Client()
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        return client;
    }

    private static StringContent Json(string payload) => new(payload, System.Text.Encoding.UTF8, "application/json");

    private sealed class DecisionFieldValidationFactory : WebApplicationFactory<Program>
    {
        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.ConfigureAppConfiguration((_, config) =>
            {
                config.AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["DJANGO_JWT_SIGNING_KEY"] = "test-signing-key",
                });
            });

            builder.ConfigureServices(services =>
            {
                services.RemoveAll<IDecisionRepository>();
                services.RemoveAll<IDecisionAccessService>();
                services.AddSingleton<IDecisionRepository, InMemoryDecisionRepository>();
                services.AddSingleton<IDecisionAccessService, OwnerAccessService>();
            });
        }
    }

    private sealed class OwnerAccessService : IDecisionAccessService
    {
        public Task<DecisionAccessContext?> AuthorizeAsync(
            HttpRequest request,
            int? projectId,
            DecisionAccessAction action,
            CancellationToken cancellationToken
        )
        {
            const string role = "Copywriter";
            return Task.FromResult<DecisionAccessContext?>(new DecisionAccessContext(
                DecisionPermissionPolicy.IsAllowed(role, action),
                1,
                null,
                false,
                projectId,
                7,
                role,
                DecisionPermissionPolicy.RoleLevel(role)
            ));
        }
    }
}
