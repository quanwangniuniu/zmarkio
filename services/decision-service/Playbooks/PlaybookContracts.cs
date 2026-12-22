using DecisionService.Decisions;

namespace DecisionService.Playbooks;

public sealed record PlaybookOptionDto(
    int Id,
    string Text,
    int Order
);

public sealed record PlaybookRequiredSignalDto(
    int Id,
    string Metric,
    string Period
);

public sealed record DecisionPlaybookDto(
    int Id,
    int? ProjectId,
    string Name,
    string Topic,
    DecisionRiskLevel? DefaultRiskLevel,
    string? ReasoningPrompt,
    bool AlwaysRequiresApproval,
    int? CreatedBy,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? ArchivedAt,
    IReadOnlyList<PlaybookOptionDto> Options,
    IReadOnlyList<PlaybookRequiredSignalDto> RequiredSignals
);

public sealed record PlaybookListResponse(
    IReadOnlyList<DecisionPlaybookDto> Items
);

public sealed record PlaybookOptionInput(
    string Text,
    int Order = 0
);

public sealed record PlaybookRequiredSignalInput(
    string Metric,
    string Period
);

// Create and update share this request body (update replaces the whole playbook).
public sealed record SavePlaybookRequest(
    string? Name,
    string? Topic,
    DecisionRiskLevel? DefaultRiskLevel,
    string? ReasoningPrompt,
    bool AlwaysRequiresApproval,
    IReadOnlyList<PlaybookOptionInput>? Options,
    IReadOnlyList<PlaybookRequiredSignalInput>? RequiredSignals,
    bool OrgWide = false
);

public sealed record PlaybookUsageDto(
    int PlaybookId,
    string Name,
    int DecisionCount,
    int ReviewedCount
);