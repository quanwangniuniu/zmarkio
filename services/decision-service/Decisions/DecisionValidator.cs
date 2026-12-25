using System.Text.RegularExpressions;

namespace DecisionService.Decisions;

public sealed class DecisionValidator
{
    public void CheckTitle(string? title)
    {
        if (title?.Length > 255)
            throw new DecisionValidationException("title", "Title must be 255 characters or fewer.");
    }

    public void CheckConfidence(int? confidenceScore)
    {
        if (confidenceScore is < 1 or > 5)
            throw new DecisionValidationException("confidenceScore", "Confidence must be between 1 and 5.");
    }

    public void CheckTopic(string? topic)
    {
        if (string.IsNullOrWhiteSpace(topic)) return;
        if (!Regex.IsMatch(topic.Trim().ToLowerInvariant(), "^[a-z0-9_-]{1,64}$"))
            throw new DecisionValidationException(
                "topic", "Topic must be 64 characters or fewer and use only letters, numbers, hyphens and underscores.");
    }

    public void CheckOptions(IReadOnlyList<DecisionOptionInput>? options)
    {
        if (options is null) return;
        if (options.Any(o => string.IsNullOrWhiteSpace(o.Text)))
            throw new DecisionValidationException("options", "Option text cannot be empty.");
        if (options.Any(o => o.Text.Length > 1000))
            throw new DecisionValidationException("options", "Option text must be 1000 characters or fewer.");
        if (options.Select(o => o.Order).Distinct().Count() != options.Count)
            throw new DecisionValidationException("options", "Each option must have a different order.");
    }
}
