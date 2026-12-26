using System.Text.RegularExpressions;

namespace DecisionService.Decisions;

public static class TopicFormatter
{
    public static string Format(string topic)
    {
        return Regex.Replace(topic.Trim().ToLowerInvariant(), "[^a-z0-9_-]+", "_");
    }
}
