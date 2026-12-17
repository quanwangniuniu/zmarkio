using System.Text.RegularExpressions;

namespace DecisionService.Decisions;

public sealed class DecisionDraftValidator
{
    public void Validate(CreateDecisionDraftRequest request) =>
        Validate(request.Title, request.ConfidenceScore, request.Topic, request.Options);

    public void Validate(UpdateDecisionDraftRequest request) =>
        Validate(request.Title, request.ConfidenceScore, request.Topic, request.Options);

    public void ValidateTopic(string? topic)
    {
        // The repository trims and lowercases a topic before saving it.
        if (topic is not null && !Regex.IsMatch(topic.Trim().ToLowerInvariant(), "^[a-z0-9_-]{0,64}$"))
            throw new DecisionValidationException(
                "topic", "Topic must be 64 characters or fewer and use only letters, numbers, hyphens and underscores.");
    }

    private void Validate(string? title, int? confidenceScore, string? topic, IReadOnlyList<DecisionOptionInput>? options)
    {
        if (title?.Length > 255)
            throw new DecisionValidationException(
                "title", "Title must be 255 characters or fewer.");

        if (confidenceScore is < 1 or > 5)
            throw new DecisionValidationException(
                "confidenceScore", "Confidence must be between 1 and 5.");

        ValidateTopic(topic);

        if (options?.Any(option => string.IsNullOrWhiteSpace(option.Text)) == true)
            throw new DecisionValidationException(
                "options", "Option text cannot be empty.");

        if (options?.Any(option => option.Text.Length > 1000) == true)
            throw new DecisionValidationException(
                "options", "Option text must be 1000 characters or fewer.");

        if (options is not null && options.Select(option => option.Order).Distinct().Count() != options.Count)
            throw new DecisionValidationException(
                "options", "Option order must be unique.");
    }
}
