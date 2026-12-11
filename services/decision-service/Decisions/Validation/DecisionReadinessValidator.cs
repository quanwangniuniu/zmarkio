using System.Linq.Expressions;
using DecisionService.Decisions;

internal static class DecisionReadinessValidator
{
    // Minimum number of signals required per decision.
    private const int minSignals = 1;
    // Minimum number of options required per decision.
    private const int minOptions = 2;

    // Checks whether the decision is complete under these eight rules.
    // 1. The title must contain non-whitespace text.
    // 2. The context summary must contain non-whitespace text.
    // 3. The reasoning must contain non-whitespace text.
    // 4. A risk level must be provided.
    // 5. A confidence score must be provided.
    // 6. At least one signal is required.
    // 7. At least two options are required.
    // 8. Exactly one option must be selected.
    internal static IReadOnlyDictionary<string, string[]> Validate(DecisionDetailDto decision)
    {
        var errors = new Dictionary<string, string[]>();

        if (string.IsNullOrWhiteSpace(decision.Title))
        {
            errors["title"] = ["Title is required."];
        }

        if (string.IsNullOrWhiteSpace(decision.ContextSummary))
        {
            errors["ContextSummary"] = ["ContextSummary is required."];
        }

        if (string.IsNullOrWhiteSpace(decision.Reasoning))
        {
            errors["Reasoning"] = ["Reasoning is required."];
        }

        if (decision.RiskLevel is null)
        {
            errors["RiskLevel"] = ["RiskLevel is required."];
        }

        if (decision.ConfidenceScore is null)
        {
            errors["ConfidenceScore"] = ["Confidence score is required."];
        }

        if (decision.Signals.Count() < minSignals)
        {
            errors["signals"] = ["At least one signal is required."];
        }

        if (decision.Options.Count < minOptions)
        {
            errors["options"] = ["At least two options are required."];
        }

        if (decision.Options.Count(option => option.IsSelected) != 1)
        {
            errors["selected_option"] = ["Exactly one option must be selected."];
        }

        return errors;
    }

    internal static void EnsureValid(DecisionDetailDto decision)
    {
        var errors = Validate(decision);

        if (errors.Count > 0)
        {
            throw new DecisionValidationException(errors);
        }
    }
}
