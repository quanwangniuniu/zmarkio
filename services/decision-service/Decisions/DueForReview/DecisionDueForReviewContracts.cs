namespace DecisionService.Decisions.DueForReview;

public sealed record DecisionDueForReviewItemDto(
    DecisionSummaryDto Decision,
    DateTimeOffset PlannedDecisionDate,
    int DaysOverdue
)
{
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
        return new(items, total, new DecisionListPosition(last.PlannedDecisionDate, last.Decision.Id).Encode());
    }
}
