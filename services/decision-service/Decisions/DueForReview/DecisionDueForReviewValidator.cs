namespace DecisionService.Decisions.DueForReview;

internal static class DecisionDueForReviewValidator
{
    internal static bool IsDue(DecisionStatus status, DateTimeOffset? planned, DateTimeOffset asOf) =>
        status == DecisionStatus.COMMITTED && planned <= asOf;

    internal static (DecisionListPosition? Cursor, int Offset, int PageSize) ValidatePage(int pageSize, string? pageToken) =>
        DecisionListValidator.Validate(new DecisionListQuery(PageSize: pageSize, PageToken: pageToken));
}
