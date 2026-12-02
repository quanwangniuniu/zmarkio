using System.Text.RegularExpressions;

namespace DecisionService.Decisions;

internal static class DecisionFieldValidator
{
    private const int MinConfidence = 1;
    private const int MaxConfidence = 5;
    private const int MaxTitleLength = 255;
    private const int MaxOptionTextLength = 1000;
    private const int MaxTopicLength = 64;
    private static readonly Regex TopicPattern = new("^[a-z0-9_-]+$");

    public static void Validate(CreateDecisionDraftRequest request)
    {
        ValidateConfidence(request.ConfidenceScore);
        ValidateTitle(request.Title);
        ValidateOptions(request.Options);
        ValidateTopic(request.Topic);
    }

    public static void Validate(UpdateDecisionDraftRequest request)
    {
        ValidateConfidence(request.ConfidenceScore);
        ValidateTitle(request.Title);
        ValidateOptions(request.Options);
        ValidateTopic(request.Topic);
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

    private static void ValidateOptions(IReadOnlyList<DecisionOptionInput>? options)
    {
        if (options is null)
        {
            return;
        }

        var seenOrders = new HashSet<int>();
        foreach (var option in options)
        {
            if (string.IsNullOrWhiteSpace(option.Text))
            {
                throw new DecisionValidationException("options", "Option text cannot be empty.");
            }
            if (option.Text.Length > MaxOptionTextLength)
            {
                throw new DecisionValidationException("options",
                    $"Option text must be {MaxOptionTextLength} characters or fewer.");
            }
            if (!seenOrders.Add(option.Order))
            {
                throw new DecisionValidationException("options", "Option order must be unique.");
            }
        }
    }

    public static void ValidateTopic(string? topic)
    {
        if (topic is null)
        {
            return;
        }

        var normalized = string.IsNullOrWhiteSpace(topic) ? "other" : topic.Trim().ToLowerInvariant();
        if (normalized.Length > MaxTopicLength)
        {
            throw new DecisionValidationException("topic",
                $"Topic must be {MaxTopicLength} characters or fewer.");
        }
        if (!TopicPattern.IsMatch(normalized))
        {
            throw new DecisionValidationException("topic",
                "Topic can only contain lowercase letters, numbers, hyphens and underscores.");
        }
    }
}
