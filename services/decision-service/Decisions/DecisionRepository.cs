namespace DecisionService.Decisions;

public enum DecisionTransitionAction
{
    PromoteToDraft,
    Commit,
    Approve,
    MarkReviewed,
    Archive,
}
public interface IDecisionRepository
{
    Task<DecisionListResponse> ListAsync(int? projectId, DecisionStatus? status, int pageSize, int pageToken, CancellationToken ct);
    Task<DecisionListResponse> ListAsync(int? projectId, DecisionFilters filters, int pageSize, int pageToken, CancellationToken ct);
    Task<DecisionDetailDto?> GetAsync(string lookup, CancellationToken ct);
    Task<DecisionDetailDto> CreateAsync(int? projectId, int? actorId, CreateDecisionDraftRequest request, CancellationToken ct);
    Task<DecisionDetailDto?> UpdateDraftAsync(string lookup, int? actorId, UpdateDecisionDraftRequest request, CancellationToken ct);
    Task<DecisionDetailDto?> TransitionAsync(string lookup, int? actorId, DecisionTransitionAction action, CancellationToken ct);
    Task<bool> DeleteAsync(string lookup, int? actorId, CancellationToken ct);
    Task<DecisionSignalListResponse> ListSignalsAsync(string lookup, CancellationToken ct);
    Task<DecisionSignalDto?> CreateSignalAsync(string lookup, int? actorId, DecisionSignalInput input, CancellationToken ct);
    Task<DecisionSignalDto?> UpdateSignalAsync(string lookup, int signalId, DecisionSignalInput input, CancellationToken ct);
    Task<bool> DeleteSignalAsync(string lookup, int signalId, CancellationToken ct);
    Task<DecisionConnectionsResponse?> GetConnectionsAsync(string lookup, CancellationToken ct);
    Task<DecisionConnectionsResponse?> UpdateConnectionsAsync(string lookup, int? actorId, bool isSuperuser, DecisionConnectionsUpdateRequest request, CancellationToken ct);
    Task<DecisionGraphResponse> GetGraphAsync(int projectId, bool allProjects, int userId, bool isSuperuser, CancellationToken ct);
    Task<DecisionTopicLabelResponse?> UpsertTopicLabelAsync(int projectId, string topic, string title, CancellationToken ct);
    Task<TopicLabelDeleteResult> DeleteTopicLabelAsync(int projectId, string topic, CancellationToken ct);
    Task<IReadOnlyList<DecisionReviewDto>?> ListReviewsAsync(string lookup, CancellationToken ct);
    Task<DecisionDetailDto?> CreateReviewAsync(string lookup, int? actorId, DecisionReviewInput input, CancellationToken ct);

}

public enum TopicLabelDeleteResult
{
    Deleted,
    NotEmpty,
    NotFound
}

public sealed class DecisionValidationException(string field, string message) : Exception(message)
{
    public string Field { get; } = field;
}

public sealed class DecisionTransitionConflictException(string message) : Exception(message)
{
}
public sealed class DecisionSelfApprovalException()
    : Exception("You cannot approve a decision you submitted.")
{
}

public sealed class DecisionConnectionsNotSupportedException()
    : Exception("Connection updates are not supported by the configured Decision storage.")
{
}