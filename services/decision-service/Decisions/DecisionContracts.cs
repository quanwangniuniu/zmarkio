using System.ComponentModel.DataAnnotations;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions;

public enum DecisionStatus
{
    PREDRAFT,
    DRAFT,
    AWAITING_APPROVAL,
    COMMITTED,
    REVIEWED,
    ARCHIVED
}

public enum DecisionRiskLevel
{
    LOW,
    MEDIUM,
    HIGH
}

public sealed record DecisionSummaryDto(
    int Id,
    string Slug,
    int ProjectSeq,
    DecisionStatus Status,
    string? Title,
    string? ContextSummary,
    string? SelectedOptionText,
    DecisionRiskLevel? RiskLevel,
    int? ConfidenceScore,
    DateTimeOffset CreatedAt,
    int? CreatedBy,
    DateTimeOffset? CommittedAt,
    int? ProjectId,
    string? ProjectName,
    string Topic,
    string TopicLabel,
    bool HasReviews,
    bool CreatedByAgent,
    Guid? AgentSessionId
);

public sealed record DecisionDetailDto(
    int Id,
    string Slug,
    int ProjectSeq,
    DecisionStatus Status,
    string? Title,
    string? ContextSummary,
    string? Reasoning,
    DecisionRiskLevel? RiskLevel,
    int? ConfidenceScore,
    string Topic,
    string TopicLabel,
    DateTimeOffset CreatedAt,
    int? CreatedBy,
    DateTimeOffset LastEditedAt,
    int? LastEditedBy,
    DateTimeOffset? CommittedAt,
    int? ProjectId,
    string? ProjectName,
    bool IsReferenceCase,
    bool CreatedByAgent,
    Guid? AgentSessionId,
    DateTimeOffset? PlannedDecisionDate,
    IReadOnlyList<DecisionSignalDto> Signals,
    IReadOnlyList<DecisionOptionDto> Options,
    DecisionOriginMeetingDto? OriginMeeting = null
);

public sealed record DecisionOriginMeetingDto(
    int Id,
    string Title,
    string? Url,
    string? DetailUrl,
    int? ProjectId,
    string? Type,
    DateOnly? ScheduledDate
);

public sealed record DecisionSignalDto(
    int Id,
    int DecisionId,
    int? CreatedBy,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string? Metric,
    string? Movement,
    string? Period,
    string Comparison,
    string? ScopeType,
    string? ScopeValue,
    decimal? DeltaValue,
    string? DeltaUnit,
    string DisplayText,
    string? DisplayTextOverride
);

public sealed record DecisionOptionDto(
    int Id,
    int DecisionId,
    string Text,
    bool IsSelected,
    int Order,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt
);

public sealed record DecisionListQuery(
    DecisionStatus? Status = null,
    int PageSize = 20,
    string? PageToken = null,
    string? Q = null,
    string? Topic = null,
    [FromQuery(Name = "risk_level")]
    DecisionRiskLevel? RiskLevel = null,
    [FromQuery(Name = "author_id")]
    long? AuthorId = null,
    [FromQuery(Name = "created_from")]
    DateTimeOffset? CreatedFrom = null,
    [FromQuery(Name = "created_to")]
    DateTimeOffset? CreatedTo = null,
    [FromQuery(Name = "committed_from")]
    DateTimeOffset? CommittedFrom = null,
    [FromQuery(Name = "committed_to")]
    DateTimeOffset? CommittedTo = null
);

public sealed record DecisionListResponse(
    IReadOnlyList<DecisionSummaryDto> Items,
    string? NextPageToken
);

public sealed record CreateDecisionDraftRequest(
    [MaxLength(255, ErrorMessage = "Title must be 255 characters or fewer.")] string? Title,
    string? ContextSummary,
    DecisionRiskLevel? RiskLevel,
    [Range(1, 5, ErrorMessage = "Confidence must be between 1 and 5.")] int? ConfidenceScore,
    string? Reasoning,
    [RegularExpression(TopicKeyRule.Pattern, ErrorMessage = TopicKeyRule.Message)] string? Topic,
    bool IsReferenceCase,
    DateTimeOffset? PlannedDecisionDate,
    IReadOnlyList<DecisionSignalInput>? Signals,
    [UniqueOptionOrder] IReadOnlyList<DecisionOptionInput>? Options,
    IReadOnlyList<int>? ParentDecisionIds,
    [property: JsonPropertyName("origin_meeting_id")] int? OriginMeetingId = null
);

public sealed record UpdateDecisionDraftRequest
{
    [JsonConstructor]
    public UpdateDecisionDraftRequest() { }

    // Preserve existing repository callers: null constructor arguments mean omitted.
    // Use JSON or an object initializer to explicitly clear a field.
    public UpdateDecisionDraftRequest(
        string? Title,
        string? ContextSummary,
        DecisionRiskLevel? RiskLevel,
        int? ConfidenceScore,
        string? Reasoning,
        string? Topic,
        bool? IsReferenceCase,
        DateTimeOffset? PlannedDecisionDate,
        IReadOnlyList<DecisionSignalInput>? Signals,
        IReadOnlyList<DecisionOptionInput>? Options,
        IReadOnlyList<int>? ParentDecisionIds,
        int? OriginMeetingId = null
    )
    {
        if (Title is not null) this.Title = Title;
        if (ContextSummary is not null) this.ContextSummary = ContextSummary;
        if (RiskLevel is not null) this.RiskLevel = RiskLevel;
        if (ConfidenceScore is not null) this.ConfidenceScore = ConfidenceScore;
        if (Reasoning is not null) this.Reasoning = Reasoning;
        if (PlannedDecisionDate is not null) this.PlannedDecisionDate = PlannedDecisionDate;
        this.Topic = Topic;
        this.IsReferenceCase = IsReferenceCase;
        this.Signals = Signals;
        this.Options = Options;
        this.ParentDecisionIds = ParentDecisionIds;
        this.OriginMeetingId = OriginMeetingId;
    }

    private string? title;
    [MaxLength(255, ErrorMessage = "Title must be 255 characters or fewer.")]
    public string? Title
    {
        get => title;
        init
        {
            title = value;
            HasTitle = true;
        }
    }

    [JsonIgnore]
    public bool HasTitle { get; private set; }

    private string? contextSummary;
    public string? ContextSummary
    {
        get => contextSummary;
        init
        {
            contextSummary = value;
            HasContextSummary = true;
        }
    }

    [JsonIgnore]
    public bool HasContextSummary { get; private set; }

    private DecisionRiskLevel? riskLevel;
    public DecisionRiskLevel? RiskLevel
    {
        get => riskLevel;
        init
        {
            riskLevel = value;
            HasRiskLevel = true;
        }
    }

    [JsonIgnore]
    public bool HasRiskLevel { get; private set; }

    private int? confidenceScore;
    [Range(1, 5, ErrorMessage = "Confidence must be between 1 and 5.")]
    public int? ConfidenceScore
    {
        get => confidenceScore;
        init
        {
            confidenceScore = value;
            HasConfidenceScore = true;
        }
    }

    [JsonIgnore]
    public bool HasConfidenceScore { get; private set; }

    private string? reasoning;
    public string? Reasoning
    {
        get => reasoning;
        init
        {
            reasoning = value;
            HasReasoning = true;
        }
    }

    [JsonIgnore]
    public bool HasReasoning { get; private set; }

    private DateTimeOffset? plannedDecisionDate;
    public DateTimeOffset? PlannedDecisionDate
    {
        get => plannedDecisionDate;
        init
        {
            plannedDecisionDate = value;
            HasPlannedDecisionDate = true;
        }
    }

    [JsonIgnore]
    public bool HasPlannedDecisionDate { get; private set; }

    [RegularExpression(TopicKeyRule.Pattern, ErrorMessage = TopicKeyRule.Message)]
    public string? Topic { get; init; }
    public bool? IsReferenceCase { get; init; }
    public IReadOnlyList<DecisionSignalInput>? Signals { get; init; }
    [UniqueOptionOrder]
    public IReadOnlyList<DecisionOptionInput>? Options { get; init; }
    public IReadOnlyList<int>? ParentDecisionIds { get; init; }
    [JsonPropertyName("origin_meeting_id")]
    public int? OriginMeetingId { get; init; }
}

public sealed record DecisionSignalInput(
    string? Metric,
    string? Movement,
    string? Period,
    string? Comparison,
    string? ScopeType,
    string? ScopeValue,
    decimal? DeltaValue,
    string? DeltaUnit,
    string? DisplayTextOverride
);

public sealed record DecisionOptionInput(
    [Required(ErrorMessage = "Option text cannot be empty.")]
    [MaxLength(1000, ErrorMessage = "Option text must be 1000 characters or fewer.")]
    string Text,
    bool IsSelected,
    int Order
);

public sealed record DecisionActionRequest(
    string? Note,
    Dictionary<string, object?>? Metadata
);

public sealed record DecisionActionResponse(
    string Detail,
    DecisionStatus Status,
    string? NextAction,
    DecisionDetailDto Decision
);

public sealed record DecisionSignalListResponse(IReadOnlyList<DecisionSignalDto> Items);

public sealed record DecisionConnectionNodeDto(int Id, string Slug, int ProjectSeq, string? Title);

public sealed record DecisionConnectionEdgeDto(int FromId, int ToId, int FromSeq, int ToSeq);

public sealed record DecisionConnectionSelfDto(int Id, int ProjectSeq);

public sealed record DecisionConnectionsResponse(
    DecisionConnectionSelfDto Self,
    IReadOnlyList<DecisionConnectionNodeDto> Connected,
    IReadOnlyList<DecisionConnectionEdgeDto> Edges
);

public sealed record DecisionGraphNodeDto(
    int Id,
    string Slug,
    string? Title,
    DecisionStatus Status,
    int? ProjectSeq,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    int? ProjectId,
    string? ProjectName,
    string? ProjectTheme,
    string? ProjectSubtitle,
    string Topic,
    string TopicLabel,
    DecisionRiskLevel? RiskLevel
);

public sealed record DecisionGraphEdgeDto(
    int From,
    int To,
    string? EdgeType
);

public sealed record DecisionGraphTopicDto(
    string Topic,
    string Title,
    string DefaultTitle
);

public sealed record DecisionGraphResponse(
    IReadOnlyList<DecisionGraphNodeDto> Nodes,
    IReadOnlyList<DecisionGraphEdgeDto> Edges,
    IReadOnlyList<DecisionGraphTopicDto> Topics
);

public sealed record DecisionTopicLabelRequest(string? Title);

public sealed record DecisionTopicLabelResponse(
    string Topic,
    string Title,
    string DefaultTitle
);

public sealed record DecisionConnectionsUpdateRequest(
    IReadOnlyList<int>? ConnectedDecisionIds,
    IReadOnlyList<int>? ConnectedDecisionSeqs
);

public sealed record DecisionReviewDto(
    int Id,
    string OutcomeText,
    string ReflectionText,
    string DecisionQuality,
    DateTimeOffset ReviewedAt,
    int? ReviewerId
);

public sealed record DecisionReviewInput(
    string OutcomeText,
    string ReflectionText,
    string DecisionQuality
);
