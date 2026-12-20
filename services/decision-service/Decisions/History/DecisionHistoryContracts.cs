using System.Text.Json.Serialization;

namespace DecisionService.Decisions.History;

public sealed record DecisionHistoryItemDto
{
    public long Id { get; init; }

    [JsonConverter(typeof(JsonNumberEnumConverter<DecisionStatus>))]
    public DecisionStatus FromStatus { get; init; }

    [JsonConverter(typeof(JsonNumberEnumConverter<DecisionStatus>))]
    public DecisionStatus ToStatus { get; init; }

    public int? ActorId { get; init; }

    public string? ActorName { get; init; }

    public DateTime Timestamp { get; init; }
}
