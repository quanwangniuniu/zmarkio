namespace DecisionService.Decisions;

internal static class DecisionListValidator
{
    public static (DecisionListPosition? Cursor, int Offset, int PageSize) Validate(DecisionListQuery query)
    {
        var (cursor, offset) = DecisionListPosition.Parse(query.PageToken);

        if (query.Q?.Length > 200)
            throw new DecisionValidationException(
                "q", "Search must be at most 200 characters.");

        if (query.RiskLevel.HasValue &&
            !Enum.IsDefined(query.RiskLevel.Value))
            throw new DecisionValidationException(
                "risk_level", "Invalid risk level.");

        if (query.CreatedFrom > query.CreatedTo)
            throw new DecisionValidationException(
                "created_to", "Must not precede created_from.");

        if (query.CommittedFrom > query.CommittedTo)
            throw new DecisionValidationException(
                "committed_to", "Must not precede committed_from.");

        return (cursor, offset, Math.Clamp(query.PageSize, 1, 100));
    }
}
