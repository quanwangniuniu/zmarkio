namespace DecisionService.Decisions;

internal static class DecisionFieldValidator
{
    private const int MinConfidence = 1;
    private const int MaxConfidence = 5;
    private const int MaxTitleLength = 255;
    private const int MaxOptionTextLength = 1000;

    public static void Validate(CreateDecisionDraftRequest request)
    {
        ValidateConfidence(request.ConfidenceScore);
        ValidateTitle(request.Title);
        ValidateOptions(request.Options);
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
}
