using System.Text.RegularExpressions;

namespace DecisionService.Decisions;

public static class KeyFormatter
{
    public static string Format(string value)
    {
        return Regex.Replace(value.Trim().ToLowerInvariant(), "[^a-z0-9_-]+", "_");
    }
}
