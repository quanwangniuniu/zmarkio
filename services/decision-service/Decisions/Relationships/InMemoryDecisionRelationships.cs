namespace DecisionService.Decisions;

public sealed partial class InMemoryDecisionRepository
{
    public Task<DecisionConnectionsResponse?> GetConnectionsAsync(string lookup, CancellationToken ct)
    {
        if (Find(lookup) is not { } existing)
        {
            return Task.FromResult<DecisionConnectionsResponse?>(null);
        }
        return Task.FromResult<DecisionConnectionsResponse?>(new DecisionConnectionsResponse(
            new DecisionConnectionSelfDto(existing.Id, existing.ProjectSeq),
            Array.Empty<DecisionConnectionNodeDto>(),
            Array.Empty<DecisionConnectionEdgeDto>()
        ));
    }

    public Task<DecisionConnectionsResponse?> UpdateConnectionsAsync(string lookup, int? actorId, bool isSuperuser, DecisionConnectionsUpdateRequest request, CancellationToken ct)
    {
        return Find(lookup) is null
            ? Task.FromResult<DecisionConnectionsResponse?>(null)
            : Task.FromException<DecisionConnectionsResponse?>(new DecisionConnectionsNotSupportedException());
    }

    private static void RejectUnsupportedParents(IReadOnlyList<int>? parentIds)
    {
        if (parentIds is { Count: > 0 })
        {
            throw new DecisionValidationException(
                "parentDecisionIds", "Parent relationships are not supported by the configured Decision storage.");
        }
    }

    public Task<DecisionGraphResponse> GetGraphAsync(int projectId, bool allProjects, int userId, bool isSuperuser, CancellationToken ct)
    {
        var projectIds = allProjects
            ? _decisions.Values
                .Where(decision => decision.ProjectId.HasValue)
                .Select(decision => decision.ProjectId!.Value)
                .Distinct()
                .ToHashSet()
            : new HashSet<int> { projectId };

        var nodes = _decisions.Values
            .Where(decision => decision.ProjectId.HasValue && projectIds.Contains(decision.ProjectId.Value))
            .OrderBy(decision => decision.ProjectId)
            .ThenBy(decision => decision.ProjectSeq)
            .ThenBy(decision => decision.Id)
            .Select(decision => new DecisionGraphNodeDto(
                decision.Id,
                decision.Slug,
                decision.Title,
                decision.Status,
                decision.ProjectSeq,
                decision.CreatedAt,
                decision.LastEditedAt,
                decision.ProjectId,
                decision.ProjectName,
                null,
                null,
                decision.Topic,
                TopicLabel(decision.Topic),
                decision.RiskLevel
            ))
            .ToList();

        var topics = nodes
            .Select(node => node.Topic)
            .Distinct()
            .OrderBy(TopicLabel)
            .Select(topic => new DecisionGraphTopicDto(topic, TopicLabel(topic), TopicLabel(topic)))
            .ToList();

        return Task.FromResult(new DecisionGraphResponse(nodes, Array.Empty<DecisionGraphEdgeDto>(), topics));
    }
}