using DecisionService.Decisions;

namespace DecisionService.Playbooks;

public interface IPlaybookRepository
{
    Task<IReadOnlyList<DecisionPlaybookDto>> ListAsync(int? projectId, bool includeArchived, CancellationToken ct);
    Task<DecisionPlaybookDto?> GetAsync(int id, CancellationToken ct);
    Task<DecisionPlaybookDto> CreateAsync(int? projectId, int? actorId, SavePlaybookRequest request, CancellationToken ct);
    Task<DecisionPlaybookDto?> UpdateAsync(int id, int? projectId, SavePlaybookRequest request, CancellationToken ct);
    Task<DecisionPlaybookDto?> ArchiveAsync(int id, CancellationToken ct);
    Task<IReadOnlyList<PlaybookUsageDto>> UsageAsync(int? projectId, CancellationToken ct);
}

public sealed record NormalizedPlaybook(
    string Name,
    string Topic,
    DecisionRiskLevel? DefaultRiskLevel,
    string? ReasoningPrompt,
    bool AlwaysRequiresApproval,
    IReadOnlyList<PlaybookOptionInput> Options,
    IReadOnlyList<PlaybookRequiredSignalInput> RequiredSignals
);

// The in-memory and Postgres implementations share this validation so both behave the same.
public static class PlaybookValidation
{
    public const int MaxNameLength = 255;
    public const int MaxTopicLength = 80;
    public const int MaxMetricLength = 120;
    public const int MaxPeriodLength = 120;

    public static NormalizedPlaybook Normalize(SavePlaybookRequest request)
    {
        var name = request.Name?.Trim();
        if (string.IsNullOrEmpty(name))
        {
            throw new DecisionValidationException("name", "Name is required.");
        }
        if (name.Length > MaxNameLength)
        {
            throw new DecisionValidationException("name", $"Name must be at most {MaxNameLength} characters.");
        }

        var topic = string.IsNullOrWhiteSpace(request.Topic) ? "general" : request.Topic.Trim();
        if (topic.Length > MaxTopicLength)
        {
            throw new DecisionValidationException("topic", $"Topic must be at most {MaxTopicLength} characters.");
        }

        var options = new List<PlaybookOptionInput>();
        foreach (var option in request.Options ?? [])
        {
            var text = option.Text?.Trim();
            if (string.IsNullOrEmpty(text))
            {
                throw new DecisionValidationException("options", "Option text is required.");
            }
            options.Add(new PlaybookOptionInput(text, option.Order));
        }

        var signals = new List<PlaybookRequiredSignalInput>();
        foreach (var signal in request.RequiredSignals ?? [])
        {
            var metric = signal.Metric?.Trim();
            var period = signal.Period?.Trim();
            if (string.IsNullOrEmpty(metric) || string.IsNullOrEmpty(period))
            {
                throw new DecisionValidationException("requiredSignals", "Each required signal needs a metric and a period.");
            }
            if (metric.Length > MaxMetricLength || period.Length > MaxPeriodLength)
            {
                throw new DecisionValidationException("requiredSignals", "A required signal metric or period is too long.");
            }
            if (!signals.Any(existing => existing.Metric == metric && existing.Period == period))
            {
                signals.Add(new PlaybookRequiredSignalInput(metric, period));
            }
        }

        var reasoningPrompt = string.IsNullOrWhiteSpace(request.ReasoningPrompt)
            ? null
            : request.ReasoningPrompt.Trim();

        return new NormalizedPlaybook(
            name,
            topic,
            request.DefaultRiskLevel,
            reasoningPrompt,
            request.AlwaysRequiresApproval,
            options.OrderBy(option => option.Order).ToList(),
            signals
        );
    }
}

public sealed class InMemoryPlaybookRepository : IPlaybookRepository
{
    private readonly object _gate = new();
    private readonly Dictionary<int, DecisionPlaybookDto> _playbooks = new();
    private int _nextPlaybookId = 1;
    private int _nextOptionId = 1;
    private int _nextSignalId = 1;

    public Task<IReadOnlyList<DecisionPlaybookDto>> ListAsync(int? projectId, bool includeArchived, CancellationToken ct)
    {
        lock (_gate)
        {
            var items = _playbooks.Values
                .Where(playbook => includeArchived || playbook.ArchivedAt is null)
                .Where(playbook => VisibleTo(playbook, projectId))
                .OrderBy(playbook => playbook.Name, StringComparer.OrdinalIgnoreCase)
                .ThenBy(playbook => playbook.Id)
                .ToList();
            return Task.FromResult<IReadOnlyList<DecisionPlaybookDto>>(items);
        }
    }

    public Task<DecisionPlaybookDto?> GetAsync(int id, CancellationToken ct)
    {
        lock (_gate)
        {
            return Task.FromResult<DecisionPlaybookDto?>(_playbooks.GetValueOrDefault(id));
        }
    }

    public Task<DecisionPlaybookDto> CreateAsync(int? projectId, int? actorId, SavePlaybookRequest request, CancellationToken ct)
    {
        var normalized = PlaybookValidation.Normalize(request);
        var now = DateTimeOffset.UtcNow;

        lock (_gate)
        {
            var id = _nextPlaybookId++;
            var playbook = new DecisionPlaybookDto(
                id,
                request.OrgWide ? null : projectId,
                normalized.Name,
                normalized.Topic,
                normalized.DefaultRiskLevel,
                normalized.ReasoningPrompt,
                normalized.AlwaysRequiresApproval,
                actorId,
                now,
                now,
                null,
                BuildOptions(normalized.Options),
                BuildSignals(normalized.RequiredSignals)
            );
            _playbooks[id] = playbook;
            return Task.FromResult(playbook);
        }
    }

    public Task<DecisionPlaybookDto?> UpdateAsync(int id, int? projectId, SavePlaybookRequest request, CancellationToken ct)
    {
        var normalized = PlaybookValidation.Normalize(request);

        lock (_gate)
        {
            if (!_playbooks.TryGetValue(id, out var existing))
            {
                return Task.FromResult<DecisionPlaybookDto?>(null);
            }

            var updated = existing with
            {
                ProjectId = request.OrgWide ? null : (projectId ?? existing.ProjectId),
                Name = normalized.Name,
                Topic = normalized.Topic,
                DefaultRiskLevel = normalized.DefaultRiskLevel,
                ReasoningPrompt = normalized.ReasoningPrompt,
                AlwaysRequiresApproval = normalized.AlwaysRequiresApproval,
                UpdatedAt = DateTimeOffset.UtcNow,
                Options = BuildOptions(normalized.Options),
                RequiredSignals = BuildSignals(normalized.RequiredSignals)
            };
            _playbooks[id] = updated;
            return Task.FromResult<DecisionPlaybookDto?>(updated);
        }
    }

    public Task<DecisionPlaybookDto?> ArchiveAsync(int id, CancellationToken ct)
    {
        lock (_gate)
        {
            if (!_playbooks.TryGetValue(id, out var existing))
            {
                return Task.FromResult<DecisionPlaybookDto?>(null);
            }

            if (existing.ArchivedAt is not null)
            {
                return Task.FromResult<DecisionPlaybookDto?>(existing);
            }

            var now = DateTimeOffset.UtcNow;
            var archived = existing with { ArchivedAt = now, UpdatedAt = now };
            _playbooks[id] = archived;
            return Task.FromResult<DecisionPlaybookDto?>(archived);
        }
    }

    // // The in-memory implementation is not wired to the decision repository, so usage stats are always 0; real counts come from the Postgres implementation.
    public Task<IReadOnlyList<PlaybookUsageDto>> UsageAsync(int? projectId, CancellationToken ct)
    {
        lock (_gate)
        {
            var items = _playbooks.Values
                .Where(playbook => VisibleTo(playbook, projectId))
                .OrderBy(playbook => playbook.Name, StringComparer.OrdinalIgnoreCase)
                .Select(playbook => new PlaybookUsageDto(playbook.Id, playbook.Name, 0, 0))
                .ToList();
            return Task.FromResult<IReadOnlyList<PlaybookUsageDto>>(items);
        }
    }

    private static bool VisibleTo(DecisionPlaybookDto playbook, int? projectId)
    {
        return projectId is null || playbook.ProjectId is null || playbook.ProjectId == projectId;
    }

    private IReadOnlyList<PlaybookOptionDto> BuildOptions(IReadOnlyList<PlaybookOptionInput> options)
    {
        return options
            .Select(option => new PlaybookOptionDto(_nextOptionId++, option.Text, option.Order))
            .ToList();
    }

    private IReadOnlyList<PlaybookRequiredSignalDto> BuildSignals(IReadOnlyList<PlaybookRequiredSignalInput> signals)
    {
        return signals
            .Select(signal => new PlaybookRequiredSignalDto(_nextSignalId++, signal.Metric, signal.Period))
            .ToList();
    }
}