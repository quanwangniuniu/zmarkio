using System.Text.RegularExpressions;

namespace DecisionService.Decisions;

public sealed record TopicKey(string Value)
{
    public static TopicKey Parse(string? topic)
    {
        if (string.IsNullOrWhiteSpace(topic)) return new TopicKey("other");
        var key = topic.Trim().ToLowerInvariant();
        if (!Regex.IsMatch(key, "^[a-z0-9_-]{1,64}$"))
            throw new DecisionValidationException(
                "topic", "Topic must be 64 characters or fewer and use only letters, numbers, hyphens and underscores.");
        return new TopicKey(key);
    }
}
