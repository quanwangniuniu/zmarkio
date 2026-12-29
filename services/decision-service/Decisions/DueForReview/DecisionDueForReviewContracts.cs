using System.Text.Json.Serialization;

namespace DecisionService.Decisions.DueForReview;

public sealed record DecisionDueForReviewItemDto
{
    public int Id { get; init; }
    public string Slug { get; init; } = null!;
    public int ProjectSeq { get; init; }
    public string? Title { get; init; }
    [JsonConverter(typeof(JsonStringEnumConverter<DecisionStatus>))]
    public DecisionStatus Status { get; init; }
    [JsonConverter(typeof(JsonStringEnumConverter<DecisionRiskLevel>))]
    public DecisionRiskLevel? RiskLevel { get; internal set; }
    public int ProjectId { get; init; }
    public bool HasReviews => false;
    public DateTimeOffset PlannedDecisionDate { get; internal set; }
    public int DaysOverdue { get; internal set; }

    public static int CalculateDaysOverdue(DateTimeOffset asOf, DateTimeOffset planned) =>
        Math.Max(0, (asOf - planned).Days);
}

public sealed record DecisionDueForReviewResponse(
    List<DecisionDueForReviewItemDto> Items, int TotalCount, string? NextPageToken)
{
    internal static DecisionDueForReviewResponse FromPage(List<DecisionDueForReviewItemDto> items, int total, int pageSize)
    {
        if (items.Count <= pageSize) return new(items, total, null);
        items.RemoveAt(pageSize);
        var last = items[^1];
        return new(items, total, new DecisionListPosition(last.PlannedDecisionDate, last.Id).Encode());
    }
}
