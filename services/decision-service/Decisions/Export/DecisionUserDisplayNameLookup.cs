using Microsoft.Extensions.Configuration;
using Npgsql;
using NpgsqlTypes;

namespace DecisionService.Decisions;

public interface IDecisionUserDisplayNameLookup
{
    Task<IReadOnlyDictionary<int, string>> GetNamesAsync(int[] userIds, CancellationToken ct);
}

internal sealed class PostgresDecisionUserDisplayNameLookup(IConfiguration configuration)
    : IDecisionUserDisplayNameLookup
{
    public async Task<IReadOnlyDictionary<int, string>> GetNamesAsync(
        int[] userIds,
        CancellationToken ct)
    {
        var names = new Dictionary<int, string>();
        var connectionString = configuration.GetConnectionString("DecisionDb")
            ?? configuration["DECISION_DB_CONNECTION_STRING"];

        if (userIds.Length == 0 || string.IsNullOrWhiteSpace(connectionString))
        {
            return names;
        }

        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(ct);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT id::integer, COALESCE(
                NULLIF(BTRIM(CONCAT_WS(' ', first_name, last_name)), ''),
                NULLIF(BTRIM(username), '')
            )
            FROM public.core_customuser
            WHERE id = ANY(@user_ids)
            """;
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