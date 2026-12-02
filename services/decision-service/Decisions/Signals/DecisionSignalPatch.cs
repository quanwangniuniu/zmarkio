using System.Globalization;
using System.Text.Json;

namespace DecisionService.Decisions;

public sealed class DecisionSignalPatch
{
    // These codes match the Signal choices in Django's decision model.
    private static readonly Dictionary<string, Dictionary<string, string>> Labels = new(StringComparer.OrdinalIgnoreCase)
    {
        ["metric"] = new()
        {
            ["ROAS"] = "ROAS", ["CPA"] = "CPA", ["CONVERSION_RATE"] = "Conversion rate",
            ["REVENUE"] = "Revenue", ["PURCHASES"] = "Purchases", ["CTR"] = "CTR",
            ["CLICKS"] = "Clicks", ["IMPRESSIONS"] = "Impressions", ["CPC"] = "CPC",
            ["CPM"] = "CPM", ["AD_SPEND"] = "Ad spend", ["AOV"] = "AOV",
        },
        ["movement"] = new()
        {
            ["SHARP_INCREASE"] = "Sharp increase", ["MODERATE_INCREASE"] = "Moderate increase",
            ["SLIGHT_INCREASE"] = "Slight increase", ["NO_SIGNIFICANT_CHANGE"] = "No significant change",
            ["SLIGHT_DECREASE"] = "Slight decrease", ["MODERATE_DECREASE"] = "Moderate decrease",
            ["SHARP_DECREASE"] = "Sharp decrease", ["VOLATILE"] = "Volatile",
            ["UNEXPECTED_SPIKE"] = "Unexpected spike", ["UNEXPECTED_DROP"] = "Unexpected drop",
        },
        ["period"] = new()
        {
            ["LAST_24_HOURS"] = "Last 24 hours", ["LAST_3_DAYS"] = "Last 3 days",
            ["LAST_7_DAYS"] = "Last 7 days", ["LAST_14_DAYS"] = "Last 14 days",
            ["LAST_30_DAYS"] = "Last 30 days",
        },
        ["comparison"] = new()
        {
            ["NONE"] = "", ["PREVIOUS_PERIOD"] = "vs previous period",
            ["SAME_PERIOD_LAST_WEEK"] = "vs same period last week", ["SINCE_LAUNCH"] = "vs since launch",
        },
    };

    internal DecisionSignalInput Input { get; }
    private readonly HashSet<string> fields;

    private DecisionSignalPatch(DecisionSignalInput input, HashSet<string> fields)
    {
        Input = input;
        this.fields = fields;
    }

    public static bool TryParse(JsonElement body, out DecisionSignalPatch? patch, out string? error)
    {
        patch = null;
        error = "Expected a signal object with correctly typed fields.";
        if (body.ValueKind != JsonValueKind.Object)
        {
            return false;
        }

        var properties = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
        foreach (var property in body.EnumerateObject())
        {
            var expectedKind = property.Name.ToLowerInvariant() switch
            {
                "deltavalue" => JsonValueKind.Number,
                "metric" or "movement" or "period" or "comparison" or "scopetype"
                    or "scopevalue" or "deltaunit" or "displaytextoverride" => JsonValueKind.String,
                _ => JsonValueKind.Undefined,
            };
            if (expectedKind == JsonValueKind.Undefined)
            {
                error = $"Unknown signal field '{property.Name}'.";
                return false;
            }
            if (!properties.TryAdd(property.Name, property.Value))
            {
                error = $"Duplicate signal field '{property.Name}'.";
                return false;
            }
            if (property.Value.ValueKind != JsonValueKind.Null &&
                (property.Value.ValueKind != expectedKind ||
                 (expectedKind == JsonValueKind.Number && !property.Value.TryGetDecimal(out _))))
            {
                error = $"Invalid JSON type or value for '{property.Name}'.";
                return false;
            }
        }

        string? ReadText(string name) =>
            properties.TryGetValue(name, out var value) ? value.GetString() : null;
        var delta = properties.GetValueOrDefault("deltaValue");
        var input = new DecisionSignalInput(
            ReadText("metric"), ReadText("movement"), ReadText("period"), ReadText("comparison"),
            ReadText("scopeType"), ReadText("scopeValue"),
            delta.ValueKind == JsonValueKind.Number ? delta.GetDecimal() : null,
            ReadText("deltaUnit"), ReadText("displayTextOverride"));
        foreach (var (field, value) in new (string, string?)[]
        {
            ("metric", input.Metric), ("movement", input.Movement),
            ("period", input.Period), ("comparison", input.Comparison),
        })
        {
            if (value is not null && !Labels[field].ContainsKey(value))
            {
                error = $"Invalid {field} choice.";
                return false;
            }
        }

        patch = new DecisionSignalPatch(input, properties.Keys.ToHashSet(properties.Comparer));
        error = null;
        return true;
    }

    public DecisionSignalDto Apply(DecisionSignalDto existing)
    {
        var updated = existing with
        {
            UpdatedAt = DateTimeOffset.UtcNow,
            Metric = Merge("metric", Input.Metric, existing.Metric),
            Movement = Merge("movement", Input.Movement, existing.Movement),
            Period = Merge("period", Input.Period, existing.Period),
            Comparison = Merge("comparison", Input.Comparison, existing.Comparison) ?? "NONE",
            ScopeType = Merge("scopeType", Input.ScopeType, existing.ScopeType),
            ScopeValue = Merge("scopeValue", Input.ScopeValue, existing.ScopeValue),
            DeltaValue = Merge("deltaValue", Input.DeltaValue, existing.DeltaValue),
            DeltaUnit = Merge("deltaUnit", Input.DeltaUnit, existing.DeltaUnit),
            DisplayTextOverride = Merge("displayTextOverride",
                string.IsNullOrWhiteSpace(Input.DisplayTextOverride) ? null : Input.DisplayTextOverride,
                existing.DisplayTextOverride),
        };

        var scope = string.IsNullOrWhiteSpace(updated.ScopeType)
            ? updated.ScopeValue
            : string.IsNullOrWhiteSpace(updated.ScopeValue)
                ? updated.ScopeType
                : $"{updated.ScopeType}: {updated.ScopeValue}";
        var delta = updated.DeltaValue is { } value && !string.IsNullOrWhiteSpace(updated.DeltaUnit)
            ? $"{value.ToString("0.##", CultureInfo.InvariantCulture)} {updated.DeltaUnit}"
            : null;
        var parts = new[]
        {
            Label("metric", updated.Metric), Label("movement", updated.Movement), Label("period", updated.Period),
            Label("comparison", updated.Comparison), scope, delta,
        };
        var displayText = string.IsNullOrWhiteSpace(updated.DisplayTextOverride)
            ? string.Join(" · ", parts.Where(part => !string.IsNullOrWhiteSpace(part)))
            : updated.DisplayTextOverride;
        return updated with { DisplayText = displayText };
    }

    private T Merge<T>(string field, T supplied, T existing) => fields.Contains(field) ? supplied : existing;

    private static string? Label(string field, string? value) =>
        value is not null && Labels[field].TryGetValue(value, out var label) ? label : value;
}
