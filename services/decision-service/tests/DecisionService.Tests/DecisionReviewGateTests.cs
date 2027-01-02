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

public sealed class DecisionReviewGateTests : IDisposable
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    private static readonly object Review = new { outcomeText = "Outcome", reflectionText = "Reflection", decisionQuality = "ACCEPTABLE" };

    private readonly ReviewGateFactory factory = new();

    public void Dispose() => factory.Dispose();

    [Theory]
    [InlineData("Data Analyst", HttpStatusCode.Created, DecisionStatus.REVIEWED)]
    [InlineData("Senior Media Buyer", HttpStatusCode.Forbidden, DecisionStatus.COMMITTED)]
    [InlineData("Copywriter", HttpStatusCode.Forbidden, DecisionStatus.COMMITTED)]
    public async Task Review_requires_approve_level_role(string role, HttpStatusCode expected, DecisionStatus status)
    {
        var decision = await CreateCommitted();
        using var client = Client(role);

        var response = await client.PostAsJsonAsync($"/api/decisions/{decision.Slug}/reviews", Review);

        Assert.Equal(expected, response.StatusCode);
        Assert.Equal(status, (await Get(decision.Slug)).Status);
    }

    [Theory]
    [InlineData("Data Analyst")]
    [InlineData("Senior Media Buyer")]
    [InlineData("Copywriter")]
    public async Task Mark_reviewed_route_is_gone(string role)
    {
        var decision = await CreateCommitted();
        using var client = Client(role);

        var response = await client.PostAsync($"/api/decisions/{decision.Slug}/mark_reviewed", null);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal(DecisionStatus.COMMITTED, (await Get(decision.Slug)).Status);
    }

    private async Task<DecisionDetailDto> CreateCommitted()
    {
        using var client = Client("Copywriter");
        var created = await client.PostAsJsonAsync("/api/decisions/drafts", new { title = "Reviewable" });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var draft = (await created.Content.ReadFromJsonAsync<DecisionDetailDto>(JsonOptions))!;

        var committed = await client.PostAsync($"/api/decisions/{draft.Slug}/commit", null);
        Assert.Equal(HttpStatusCode.OK, committed.StatusCode);
        return draft;
    }

    private async Task<DecisionDetailDto> Get(string slug)
    {
        using var client = Client("Copywriter");
        return (await client.GetFromJsonAsync<DecisionDetailDto>($"/api/decisions/{slug}", JsonOptions))!;
    }

    private HttpClient Client(string role)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("x-project-id", "12");
        client.DefaultRequestHeaders.Add("x-test-user", "1");
        client.DefaultRequestHeaders.Add("x-test-role", role);
        return client;
    }

    private sealed class ReviewGateFactory : WebApplicationFactory<Program>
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
                services.AddSingleton<IDecisionAccessService, HeaderAccessService>();
            });
        }
    }

    private sealed class HeaderAccessService : IDecisionAccessService
    {
        public Task<DecisionAccessContext?> AuthorizeAsync(
            HttpRequest request,
            int? projectId,
            DecisionAccessAction action,
            CancellationToken cancellationToken
        )
        {
            var role = request.Headers["x-test-role"].ToString();
            return Task.FromResult<DecisionAccessContext?>(new DecisionAccessContext(
                DecisionPermissionPolicy.IsAllowed(role, action),
                int.Parse(request.Headers["x-test-user"].ToString()),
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
