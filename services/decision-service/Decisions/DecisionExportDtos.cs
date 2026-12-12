namespace DecisionService.Decisions;

public sealed record DecisionFilters(
    DecisionStatus? Status = null,
    DecisionRiskLevel? RiskLevel = null,
    DateTimeOffset? CommittedFrom = null,
    DateTimeOffset? CommittedTo = null
);

public sealed record DecisionExportRow(
    int ProjectSeq,
    string? Title,
    DecisionStatus Status,
    DecisionRiskLevel? RiskLevel,
    int? Confidence,
    string Topic,
    string? SelectedOptionText,
    string? Author,
    string? CommittedBy,
    DateTimeOffset? CommittedAt,
    string? ApprovedBy,
    DateTimeOffset? ApprovedAt,
    long? ReviewCount,
    string? LatestReviewQuality
);
