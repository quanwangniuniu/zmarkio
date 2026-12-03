using Npgsql;
using NpgsqlTypes;

namespace DecisionService.Decisions;

public interface IDecisionUserDisplayNameLookup
{
    Task<IReadOnlyDictionary<int, string>> GetNamesAsync(
        int[] userIds,
        CancellationToken ct);
}

internal sealed class PostgresDecisionUserDisplayNameLookup(NpgsqlDataSource dataSource)
    : IDecisionUserDisplayNameLookup
{
    public async Task<IReadOnlyDictionary<int, string>> GetNamesAsync(
        int[] userIds,
        CancellationToken ct)
    {
        var names = new Dictionary<int, string>();
        if (userIds.Length == 0)
        {
            return names;
        }

        await using var command = dataSource.CreateCommand("""
            SELECT id::integer, COALESCE(
                NULLIF(BTRIM(CONCAT_WS(' ', first_name, last_name)), ''),
                NULLIF(BTRIM(username), '')
            ) AS display_name
            FROM public.core_customuser
            WHERE id = ANY(@user_ids)
            """);

        command.Parameters.AddWithValue(
            "user_ids", NpgsqlDbType.Array | NpgsqlDbType.Integer, userIds);

        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            if (!reader.IsDBNull(1))
            {
                names.Add(reader.GetInt32(0), reader.GetString(1));
            }
        }

        return names;
    }
}