namespace DecisionService.Decisions;

public sealed class DecisionValidator
{
    public void ValidateDecision(IDecisionDraftRequest request)
    {
        var options = request.Options ?? [];

        if (request.Title?.Length > 255)
            throw new DecisionValidationException("title", "Title must be 255 characters or fewer.");

        if (request.ConfidenceScore is < 1 or > 5)
            throw new DecisionValidationException("confidenceScore", "Confidence must be between 1 and 5.");

        if (options.Any(o => string.IsNullOrWhiteSpace(o.Text)))
            throw new DecisionValidationException("options", "Option text cannot be empty.");

        if (options.Any(o => o.Text.Length > 1000))
            throw new DecisionValidationException("options", "Option text must be 1000 characters or fewer.");

        if (options.DistinctBy(o => o.Order).Count() != options.Count)
            throw new DecisionValidationException("options", "Each option must have a different order.");

        if (request.Topic?.Length > 64)
            throw new DecisionValidationException("topic", "Topic must be 64 characters or fewer.");
    }

    public void ValidateReview(DecisionReviewInput input)
    {
        ValidateText("outcomeText", input.OutcomeText);
        ValidateText("reflectionText", input.ReflectionText);

        if (input.DecisionQuality is not ("GOOD" or "ACCEPTABLE" or "POOR"))
            throw new DecisionValidationException("decisionQuality", "Decision quality must be GOOD, ACCEPTABLE or POOR.");
    }

    private void ValidateText(string field, string text)
    {
        if (string.IsNullOrWhiteSpace(text))
            throw new DecisionValidationException(field, "This field is required.");

        if (text.Length > 2000)
            throw new DecisionValidationException(field, "Must be 2000 characters or fewer.");
    }
}
