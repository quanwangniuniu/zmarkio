namespace DecisionService.Decisions.DueForReview;

internal static class DecisionDueForReviewValidator
{
    internal static void ValidateProjectId(int projectId)
    {
        if (projectId <= 0)
        {
            throw new DecisionValidationException("project_id", "Project id must be positive.");
        }
    }

    internal static (DecisionListPosition? Cursor, int Offset, int PageSize) ValidatePage(int pageSize, string? pageToken) =>
        DecisionListValidator.Validate(new DecisionListQuery(PageSize: pageSize, PageToken: pageToken));
}
