using Npgsql;
using NpgsqlTypes;

namespace DecisionService.Decisions.History;

public sealed class PostgresDecisionHistoryRepository
{
    internal async Task<DecisionHistoryResponse> ListHistoryAsync(
        TenantSession session, int decisionId, int pageSize, long? pageToken, CancellationToken ct)
    {
        using var command = CreateCommand(session);
        // Users live in public, not in the tenant schema the session's search_path points at.
        command.CommandText = """
            SELECT
                t.id,
                t.from_status,
                t.to_status,
                t.triggered_by_id,
                COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.username) AS actor_name,
                t."timestamp"
            FROM decision_state_transitions t
            LEFT JOIN public.core_customuser u ON u.id = t.triggered_by_id
            WHERE t.decision_id = @decision_id
              AND t.is_deleted = false
              AND (@page_token::bigint IS NULL OR t.id < @page_token::bigint)
            ORDER BY t.id DESC
            LIMIT @limit
            """;
        command.Parameters.AddWithValue("decision_id", decisionId);
        command.Parameters.AddWithValue("page_token", NpgsqlDbType.Bigint, (object?)pageToken ?? DBNull.Value);
        command.Parameters.AddWithValue("limit", pageSize + 1);

        var items = new List<DecisionHistoryItemDto>();
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            items.Add(new DecisionHistoryItemDto(
                reader.GetInt64(0),
                Enum.Parse<DecisionStatus>(reader.GetString(1), ignoreCase: true),
                Enum.Parse<DecisionStatus>(reader.GetString(2), ignoreCase: true),
                reader.IsDBNull(3) ? null : reader.GetInt32(3),
                reader.IsDBNull(4) ? null : reader.GetString(4),
                reader.GetFieldValue<DateTimeOffset>(5)
            ));
        }

        // One extra row was fetched to tell whether another page exists.
        var hasMore = items.Count > pageSize;
        if (hasMore)
        {
            items.RemoveAt(pageSize);
        }
        return new DecisionHistoryResponse(items, hasMore ? items[^1].Id.ToString() : null);
    }

    private static NpgsqlCommand CreateCommand(TenantSession session)
    {
        var command = session.Connection.CreateCommand();
        command.Transaction = session.Transaction;
        return command;
    }
}
