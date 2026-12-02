namespace DecisionService.Decisions;

internal static class DecisionFieldValidator
{
    private const int MinConfidence = 1;
    private const int MaxConfidence = 5;

    public static void Validate(CreateDecisionDraftRequest request)
    {
        ValidateConfidence(request.ConfidenceScore);
    }

    private static void ValidateConfidence(int? confidence)
    {
        if (confidence is < MinConfidence or > MaxConfidence)
        {
            throw new DecisionValidationException("confidenceScore",
                $"Confidence must be between {MinConfidence} and {MaxConfidence}.");
        }
    }
}
