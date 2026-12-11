using System.ComponentModel.DataAnnotations;

namespace DecisionService.Decisions;

/// <summary>
/// Topic keys, checked the way the repository stores them: surrounding spaces are trimmed and the key is lowercased,
/// so the pattern allows both and limits what is left to 64 letters, digits, hyphens and underscores.
/// </summary>
public static class TopicKeyRule
{
    public const string Pattern = @"^\s*([A-Za-z0-9_-]{1,64})?\s*$";
    public const string Message = "Topic must be 64 characters or fewer and use only letters, numbers, hyphens and underscores.";
}

[AttributeUsage(AttributeTargets.Property | AttributeTargets.Parameter)]
public sealed class UniqueOptionOrderAttribute : ValidationAttribute
{
    public UniqueOptionOrderAttribute() : base("Option order must be unique.") { }

    public override bool IsValid(object? value) =>
        value is not IReadOnlyCollection<DecisionOptionInput> options ||
        options.Select(option => option.Order).Distinct().Count() == options.Count;
}
