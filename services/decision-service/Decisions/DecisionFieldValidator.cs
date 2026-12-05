using System.Text;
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

    public static void Validate(CreateDecisionDraftRequest request, bool topicExists = false)
    {
        ValidateConfidence(request.ConfidenceScore);
        ValidateTitle(request.Title);
        ValidateOptions(request.Options);
        if (!topicExists) ValidateTopic(request.Topic);
    }

    public static void Validate(UpdateDecisionDraftRequest request, bool topicExists = false)
    {
        ValidateConfidence(request.ConfidenceScore);
        ValidateTitle(request.Title);
        ValidateOptions(request.Options);
        if (!topicExists) ValidateTopic(request.Topic);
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

    /// <summary>Same normalisation the repository uses when it stores and looks up a topic.</summary>
    public static string NormalizeTopic(string? topic) =>
        string.IsNullOrWhiteSpace(topic) ? "other" : topic.Trim().ToLowerInvariant();

    /// <summary>
    /// Base key for a new topic, following the backend slug convention (core/slug_mixins.py):
    /// slugify the name; use "topic-" plus 8 random characters when nothing is left (e.g. Chinese names);
    /// prefix a purely numeric slug. Leaves room for a "-N" suffix when the key is taken.
    /// </summary>
    public static string BaseTopicKey(string name)
    {
        var slug = Slugify(name);
        if (slug.Length == 0)
        {
            return $"topic-{Guid.NewGuid():N}"[..14];
        }
        if (slug.All(char.IsDigit))
        {
            slug = $"topic-{slug}";
        }
        return slug.Length <= MaxTopicLength - 4 ? slug : slug[..(MaxTopicLength - 4)].TrimEnd('-', '_');
    }

    /// <summary>Topics saved before the key rule existed (e.g. "budget shift") stay usable.</summary>
    public static async Task<bool> IsExistingTopicAsync(
        IDecisionRepository repository, int? projectId, string? topic, CancellationToken ct) =>
        projectId is not null && topic is not null &&
        await repository.TopicExistsAsync(projectId.Value, NormalizeTopic(topic), ct);

    /// <summary>
    /// True when the topic breaks the key rule but was saved before it, so the rule is skipped.
    /// A valid topic never needs the lookup, so normal saves make no extra query.
    /// </summary>
    public static async Task<bool> SkipsTopicRuleAsync(
        IDecisionRepository repository, int? projectId, string? topic, CancellationToken ct)
    {
        if (topic is null) return false;
        var normalized = NormalizeTopic(topic);
        if (normalized.Length <= MaxTopicLength && TopicPattern.IsMatch(normalized)) return false;
        return await IsExistingTopicAsync(repository, projectId, topic, ct);
    }

    // Mirrors django.utils.text.slugify: ASCII only, lowercase, spaces and dashes collapse to one dash.
    private static string Slugify(string value)
    {
        var ascii = new string(value.Normalize(NormalizationForm.FormKD).Where(c => c < 128).ToArray());
        var cleaned = Regex.Replace(ascii.ToLowerInvariant(), @"[^\w\s-]", "");
        return Regex.Replace(cleaned, @"[-\s]+", "-").Trim('-', '_');
    }
}
