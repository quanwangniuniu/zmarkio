using System.Globalization;
using System.Text;

namespace DecisionService.Decisions;

public sealed record DecisionListQuery(
    DecisionStatus? Status = null,
    int PageSize = 20,
    string? PageToken = null,
    string? Q = null,
    string? Topic = null,
    DecisionRiskLevel? RiskLevel = null,
    long? AuthorId = null,
    DateTimeOffset? CreatedFrom = null,
    DateTimeOffset? CreatedTo = null,
    DateTimeOffset? CommittedFrom = null,
    DateTimeOffset? CommittedTo = null
);

// Versioned, opaque continuation token. Dates retain PostgreSQL microsecond precision.
public sealed record DecisionListPosition(DateTimeOffset CreatedAt, long Id)
{
    public string Encode() => "v1." + Convert.ToBase64String(Encoding.UTF8.GetBytes(
        $"{CreatedAt.UtcDateTime.Ticks.ToString(CultureInfo.InvariantCulture)}:{Id.ToString(CultureInfo.InvariantCulture)}"))
        .TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static (DecisionListPosition? Cursor, int Offset) Parse(string? token)
    {
        if (string.IsNullOrEmpty(token)) return (null, 0);
        // Compatibility with integer OFFSET tokens for one release, including the old clamp.
        if (int.TryParse(token, NumberStyles.Integer, CultureInfo.InvariantCulture, out var offset))
            return (null, Math.Max(0, offset));
        if (token.Length > 128 || !token.StartsWith("v1.", StringComparison.Ordinal))
            throw new DecisionValidationException("pageToken", "Invalid page token.");
        try
        {
            var encoded = token[3..].Replace('-', '+').Replace('_', '/');
            encoded = encoded.PadRight((encoded.Length + 3) / 4 * 4, '=');
            var parts = Encoding.UTF8.GetString(Convert.FromBase64String(encoded)).Split(':');
            if (parts.Length != 2
                || !long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var ticks)
                || !long.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var id)
                || id <= 0)
                throw new FormatException();
            return (new DecisionListPosition(new DateTimeOffset(ticks, TimeSpan.Zero), id), 0);
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException)
        {
            throw new DecisionValidationException("pageToken", "Invalid page token.");
        }
    }
}
