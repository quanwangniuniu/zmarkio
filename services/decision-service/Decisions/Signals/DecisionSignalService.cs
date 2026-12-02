namespace DecisionService.Decisions;

public sealed class DecisionSignalService(IDecisionRepository repository, IDecisionAccessService accessService)
{
    public Task<DecisionDetailDto?> GetAsync(string lookup, CancellationToken ct) =>
        repository.GetAsync(lookup, ct);

    public Task<DecisionAccessContext?> AuthorizeAsync(
        HttpRequest request, DecisionDetailDto decision, DecisionAccessAction action, CancellationToken ct)
    {
        var rawProjectId = request.Headers.TryGetValue("x-project-id", out var header)
            ? header.ToString()
            : request.Query["project_id"].ToString();
        int? projectId = int.TryParse(rawProjectId, out var parsed) ? parsed : null;
        return accessService.AuthorizeAsync(request, decision.ProjectId ?? projectId, action, ct);
    }

    public Task<DecisionSignalListResponse> ListSignalsAsync(string lookup, CancellationToken ct) =>
        repository.ListSignalsAsync(lookup, ct);

    public Task<DecisionSignalDto?> CreateSignalAsync(string lookup, int? actorId, DecisionSignalInput input, CancellationToken ct) =>
        repository.CreateSignalAsync(lookup, actorId, input, ct);

    public Task<DecisionSignalDto?> UpdateSignalAsync(string lookup, int signalId, DecisionSignalPatch patch, CancellationToken ct) =>
        repository.UpdateSignalAsync(lookup, signalId, patch, ct);

    public Task<bool> DeleteSignalAsync(string lookup, int signalId, CancellationToken ct) =>
        repository.DeleteSignalAsync(lookup, signalId, ct);
}
