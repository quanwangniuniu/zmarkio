using System.Text.Json;
using System.Text.Json.Serialization;
using DecisionService.Decisions;
using Xunit;

namespace DecisionService.Tests;

public sealed class DraftMergePatchTests
{
    public static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    public const string SeedJson = """
        {"title":"Original","contextSummary":"Context","reasoning":"Reason",
         "riskLevel":"MEDIUM","confidenceScore":3,"plannedDecisionDate":"2026-12-01T00:00:00+00:00",
         "topic":"general","isReferenceCase":true,
         "options":[{"text":"Original option","isSelected":true,"order":1}],
         "signals":[{"metric":"CTR"}]}
        """;

    public static IEnumerable<object[]> Cases()
    {
        foreach (var (field, value) in new (string, string)[]
        {
            ("title", "\"Updated\""), ("contextSummary", "\"Updated context\""),
            ("reasoning", "\"Updated reasoning\""), ("riskLevel", "\"HIGH\""),
            ("confidenceScore", "4"), ("plannedDecisionDate", "\"2027-01-02T00:00:00+00:00\""),
        })
        {
            yield return [field, "{}"];
            yield return [field, $$"""{"{{field}}":null}"""];
            yield return [field, $$"""{"{{field}}":{{value}}}"""];
        }
    }

    public static IEnumerable<object[]> DatabaseCases()
    {
        foreach (var status in new[] { DecisionStatus.PREDRAFT, DecisionStatus.DRAFT, DecisionStatus.AWAITING_APPROVAL })
        foreach (var row in Cases())
            yield return [row[0], row[1], status];
    }

    internal static CreateDecisionDraftRequest Seed() =>
        JsonSerializer.Deserialize<CreateDecisionDraftRequest>(SeedJson, JsonOptions)!;

    internal static UpdateDecisionDraftRequest Parse(string payload) =>
        JsonSerializer.Deserialize<UpdateDecisionDraftRequest>(payload, JsonOptions)!;

    internal static void AssertApplied(DecisionDetailDto before, DecisionDetailDto after, string payload)
    {
        var original = JsonSerializer.SerializeToElement(before, JsonOptions);
        var result = JsonSerializer.SerializeToElement(after, JsonOptions);
        using var patch = JsonDocument.Parse(payload);
        foreach (var field in new[] { "title", "contextSummary", "reasoning", "riskLevel", "confidenceScore", "plannedDecisionDate" })
        {
            var expected = patch.RootElement.TryGetProperty(field, out var supplied) ? supplied : original.GetProperty(field);
            Assert.Equal(expected.ToString(), result.GetProperty(field).ToString());
            Assert.Equal(expected.ValueKind, result.GetProperty(field).ValueKind);
        }
        Assert.Equal(before.Topic, after.Topic);
        Assert.Equal(before.IsReferenceCase, after.IsReferenceCase);
        Assert.Equal(before.Options, after.Options);
        Assert.Equal(before.Signals, after.Signals);
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public async Task InMemory_preserves_clears_and_sets_fields(string field, string payload)
    {
        var repository = new InMemoryDecisionRepository();
        var before = await repository.CreateAsync(10, 1, Seed(), CancellationToken.None);
        var request = Parse(payload);
        using var document = JsonDocument.Parse(payload);
        var property = typeof(UpdateDecisionDraftRequest).GetProperty("Has" + char.ToUpperInvariant(field[0]) + field[1..])!;
        Assert.Equal(document.RootElement.TryGetProperty(field, out _), (bool)property.GetValue(request)!);
        await repository.UpdateDraftAsync(before.Slug, 1, request, CancellationToken.None);
        AssertApplied(before, (await repository.GetAsync(before.Slug, CancellationToken.None))!, payload);
    }

    [Fact]
    public void Presence_is_case_insensitive_ignored_on_wire_and_preserved_by_with()
    {
        var request = Parse("""{"CONFIDENCESCORE":null,"hasTitle":true}""");
        Assert.True(request.HasConfidenceScore);
        Assert.False(request.HasTitle);
        var copy = request with { Title = null };
        Assert.True(copy.HasTitle);
        Assert.True(copy.HasConfidenceScore);
        Assert.False(request.HasTitle);
        Assert.DoesNotContain("hasConfidenceScore", JsonSerializer.Serialize(copy, JsonOptions));
    }

    [Fact]
    public void Existing_constructor_null_arguments_still_mean_omitted()
    {
        var request = new UpdateDecisionDraftRequest(null, null, null, null, null, "pricing", false, null, null, null, []);
        Assert.False(request.HasTitle);
        Assert.False(request.HasContextSummary);
        Assert.False(request.HasReasoning);
        Assert.False(request.HasRiskLevel);
        Assert.False(request.HasConfidenceScore);
        Assert.False(request.HasPlannedDecisionDate);
        Assert.False(request.IsReferenceCase);
        Assert.Empty(request.ParentDecisionIds!);
    }

    [Fact]
    public async Task Mixed_patch_preserves_other_field_semantics_and_zero_values()
    {
        var repository = new InMemoryDecisionRepository();
        var before = await repository.CreateAsync(10, 1, Seed(), CancellationToken.None);
        var updated = await repository.UpdateDraftAsync(before.Slug, 1,
            Parse("""{"title":null,"confidenceScore":0,"riskLevel":0,"reasoning":"","topic":null,"isReferenceCase":false,"options":[],"signals":null,"parentDecisionIds":null}"""), CancellationToken.None);
        Assert.Null(updated!.Title);
        Assert.Equal(0, updated.ConfidenceScore);
        Assert.Equal(DecisionRiskLevel.LOW, updated.RiskLevel);
        Assert.Equal("", updated.Reasoning);
        Assert.Equal(before.ContextSummary, updated.ContextSummary);
        Assert.Equal(before.Topic, updated.Topic);
        Assert.Equal(before.PlannedDecisionDate, updated.PlannedDecisionDate);
        Assert.False(updated.IsReferenceCase);
        Assert.Empty(updated.Options);
        Assert.Equal(before.Signals, updated.Signals);
    }
}
