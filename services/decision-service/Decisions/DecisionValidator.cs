namespace DecisionService.Decisions;

public sealed class DecisionValidator
{
    public void ValidateDecision(string? title, int? confidenceScore, IReadOnlyList<DecisionOptionInput>? options, string? topic)
    {
        if (title?.Length > 255)
            throw new DecisionValidationException("title", "Title must be 255 characters or fewer.");

        if (confidenceScore is < 1 or > 5)
            throw new DecisionValidationException("confidenceScore", "Confidence must be between 1 and 5.");

        if (options is not null && options.Any(o => o.Text.Length > 1000))
            throw new DecisionValidationException("options", "Option text must be 1000 characters or fewer.");

        ValidateTopic(topic);
    }

    public void ValidateTopic(string? topic)
    {
        if (topic?.Length > 64)
            throw new DecisionValidationException("topic", "Topic must be 64 characters or fewer.");
    }
}
