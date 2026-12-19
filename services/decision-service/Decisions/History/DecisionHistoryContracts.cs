namespace DecisionService.Decisions.History;

public sealed record DecisionHistoryItemDto(
    long Id,
    int FromStatus,
    int ToStatus,
    int? ActorId,
    string? ActorName,
    DateTimeOffset Timestamp
);
