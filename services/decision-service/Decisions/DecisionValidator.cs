namespace DecisionService.Decisions;

public interface IDecisionDraftRequest
{
    string? Title { get; }
    int? ConfidenceScore { get; }
    IReadOnlyList<DecisionOptionInput>? Options { get; }
    string? Topic { get; }
}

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
}
