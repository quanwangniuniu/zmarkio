namespace DecisionService.Decisions;

internal static class DecisionFieldValidator
{
    private const int MinConfidence = 1;
    private const int MaxConfidence = 5;
    private const int MaxTitleLength = 255;

    public static void Validate(CreateDecisionDraftRequest request)
    {
        ValidateConfidence(request.ConfidenceScore);
        ValidateTitle(request.Title);
    }

    private static void ValidateConfidence(int? confidence)
    {
        if (confidence is < MinConfidence or > MaxConfidence)
        {
            throw new DecisionValidationException("confidenceScore",
                $"Confidence must be between {MinConfidence} and {MaxConfidence}.");
        }
    }

    private static void ValidateTitle(string? title)
    {
        if (title is not null && title.Length > MaxTitleLength)
        {
            throw new DecisionValidationException("title",
                $"Title must be {MaxTitleLength} characters or fewer.");
        }
    }
}
