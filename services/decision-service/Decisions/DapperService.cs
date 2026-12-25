using Dapper;

namespace DecisionService.Decisions;

public class DapperService(TenantConnectionFactory connections)
{
    public DynamicParameters CreateParameters() => new();

    public async Task<IEnumerable<T>> QueryAsync<T>(string sql, DynamicParameters parameters)
    {
        await using var session = await connections.OpenAsync(CancellationToken.None);
        return await session.Connection.QueryAsync<T>(sql, parameters, session.Transaction);
    }
}
