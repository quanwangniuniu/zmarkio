using System.Globalization;
using System.IO.Pipelines;
using System.Text;

namespace DecisionService.Decisions;

public sealed class DecisionExportService(IDecisionRepository repository)
{
    private const string Header =
        "\uFEFFproject_seq,title,status,risk_level,confidence,topic,selected_option_text,author," +
        "committed_by,committed_at,approved_by,approved_at,review_count,latest_review_quality\r\n";

    public async Task WriteCsvAsync(
        int projectId,
        DecisionFilters filters,
        PipeWriter writer,
        CancellationToken ct)
    {
        await using var rows = repository.ExportAsync(projectId, filters, ct)
            .GetAsyncEnumerator(ct);

        var hasRow = await rows.MoveNextAsync();
        var flush = await writer.WriteAsync(Encoding.UTF8.GetBytes(Header), ct);
        if (!hasRow || flush.IsCanceled || flush.IsCompleted)
        {
            return;
        }

        do
        {
            var line = FormatRow(rows.Current);
            flush = await writer.WriteAsync(Encoding.UTF8.GetBytes(line), ct);
            if (flush.IsCanceled || flush.IsCompleted)
            {
                return;
            }
        }
        while (await rows.MoveNextAsync());
    }

    private static string FormatRow(DecisionExportRow row)
    {
        var culture = CultureInfo.InvariantCulture;

        return string.Join(',',
            row.ProjectSeq.ToString(culture),
            Escape(row.Title),
            row.Status.ToString(),
            row.RiskLevel?.ToString(),
            row.Confidence?.ToString(culture),
            Escape(row.Topic),
            Escape(row.SelectedOptionText),
            row.AuthorId?.ToString(culture),
            row.CommittedById?.ToString(culture),
            row.CommittedAt?.ToString("O", culture),
            row.ApprovedById?.ToString(culture),
            row.ApprovedAt?.ToString("O", culture),
            row.ReviewCount.ToString(culture),
            Escape(row.LatestReviewQuality)
        ) + "\r\n";
    }

    private static string Escape(string? value)
    {
        if (value is null)
        {
            return string.Empty;
        }

        if (value.Length > 0 && (value[0] is '=' or '+' or '-' or '@' or '\t' or '\r'))
        {
            value = "'" + value;
        }

        return value.AsSpan().IndexOfAny(",\"\r\n") >= 0
            ? "\"" + value.Replace("\"", "\"\"") + "\""
            : value;
    }
}