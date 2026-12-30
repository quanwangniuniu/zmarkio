using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace DecisionService.Decisions;

public sealed partial class SchemaMigrator(NpgsqlDataSource dataSource)
{
    // MED-556: optional `schema` runs the migrations inside that tenant schema.
    public async Task<IReadOnlyList<string>> ApplyAsync(string migrationsDirectory, CancellationToken cancellationToken, string? schema = null)
    {
        // MED-556: the schema name is concatenated into SET LOCAL below, so only allow org_* names.
        if (schema is not null && !TenantSchemaName().IsMatch(schema))
        {
            throw new ArgumentException($"Invalid tenant schema name: {schema}", nameof(schema));
        }

        var migrations = await LoadAsync(migrationsDirectory, cancellationToken);

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);

        // MED-556: one migrator at a time per schema (several replicas can start together).
        await using (var lockCommand = new NpgsqlCommand(
            "SELECT pg_advisory_xact_lock(hashtext('decision_schema_migrations'), hashtext(@schema))",
            connection,
            transaction))
        {
            lockCommand.Parameters.AddWithValue("schema", schema ?? "public");
            await lockCommand.ExecuteNonQueryAsync(cancellationToken);
        }

        // MED-556: with this, the unqualified ledger table and all migration tables live in the tenant schema.
        if (schema is not null)
        {
            await using var searchPath = new NpgsqlCommand($"SET LOCAL search_path = \"{schema}\", public", connection, transaction);
            await searchPath.ExecuteNonQueryAsync(cancellationToken);
        }

        await using (var ledger = new NpgsqlCommand(
            """
            CREATE TABLE IF NOT EXISTS decision_schema_migrations (
                version text PRIMARY KEY,
                checksum text NOT NULL,
                applied_at timestamptz NOT NULL DEFAULT now()
            )
            """,
            connection,
            transaction))
        {
            await ledger.ExecuteNonQueryAsync(cancellationToken);
        }

        var history = new Dictionary<string, string>(StringComparer.Ordinal);
        await using (var select = new NpgsqlCommand(
            "SELECT version, checksum FROM decision_schema_migrations",
            connection,
            transaction))
        await using (var reader = await select.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                history[reader.GetString(0)] = reader.GetString(1);
            }
        }

        var latest = history.Keys.OrderBy(version => version, StringComparer.Ordinal).LastOrDefault() ?? string.Empty;
        var applied = new List<string>();
        foreach (var migration in migrations)
        {
            if (history.TryGetValue(migration.Version, out var checksum))
            {
                if (checksum != migration.Checksum)
                {
                    throw new InvalidOperationException($"Checksum mismatch for {migration.Name}.");
                }
                continue;
            }
            if (string.CompareOrdinal(migration.Version, latest) <= 0)
            {
                throw new InvalidOperationException($"Cannot apply {migration.Name} after recorded version {latest}.");
            }

            await using (var run = new NpgsqlCommand(migration.Sql, connection, transaction))
            {
                await run.ExecuteNonQueryAsync(cancellationToken);
            }
            await using (var record = new NpgsqlCommand(
                "INSERT INTO decision_schema_migrations (version, checksum) VALUES (@version, @checksum)",
                connection,
                transaction))
            {
                record.Parameters.AddWithValue("version", migration.Version);
                record.Parameters.AddWithValue("checksum", migration.Checksum);
                await record.ExecuteNonQueryAsync(cancellationToken);
            }
            applied.Add(migration.Name);
        }

        await transaction.CommitAsync(cancellationToken);
        return applied;
    }

    // MED-556: applies the migrations to every org_* schema. One broken org must not stop the others
    // or the service, so failures are logged and returned instead of thrown.
    public async Task<IReadOnlyList<string>> ApplyToTenantsAsync(string migrationsDirectory, ILogger logger, CancellationToken cancellationToken)
    {
        var failed = new List<string>();
        foreach (var schema in await ListTenantSchemasAsync(cancellationToken))
        {
            try
            {
                var applied = await ApplyAsync(migrationsDirectory, cancellationToken, schema);
                if (applied.Count > 0)
                {
                    logger.LogInformation("Applied {Count} decision migration(s) to {Schema}: {Names}", applied.Count, schema, string.Join(", ", applied));
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                failed.Add(schema);
                logger.LogError(ex, "Decision migration failed for schema {Schema}", schema);
            }
        }
        return failed;
    }

    private async Task<IReadOnlyList<string>> ListTenantSchemasAsync(CancellationToken cancellationToken)
    {
        var schemas = new List<string>();
        await using var command = dataSource.CreateCommand("SELECT nspname FROM pg_namespace WHERE nspname LIKE 'org\\_%' ORDER BY nspname");
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var name = reader.GetString(0);
            if (TenantSchemaName().IsMatch(name))
            {
                schemas.Add(name);
            }
        }
        return schemas;
    }

    private static async Task<IReadOnlyList<Migration>> LoadAsync(string directory, CancellationToken cancellationToken)
    {
        var migrations = new List<Migration>();
        var versions = new HashSet<string>(StringComparer.Ordinal);
        var paths = Directory.GetFiles(directory, "*.sql").OrderBy(path => Path.GetFileName(path), StringComparer.Ordinal);
        foreach (var path in paths)
        {
            var name = Path.GetFileName(path);
            var match = MigrationFileName().Match(name);
            if (!match.Success)
            {
                throw new InvalidOperationException($"Migration must use NNN_name.sql: {name}");
            }
            var version = match.Groups[1].Value;
            if (!versions.Add(version))
            {
                throw new InvalidOperationException($"Duplicate migration version: {version}");
            }
            var sql = (await File.ReadAllTextAsync(path, cancellationToken)).Replace("\r\n", "\n");
            var checksum = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sql)));
            migrations.Add(new Migration(version, name, sql, checksum));
        }
        return migrations;
    }

    private sealed record Migration(string Version, string Name, string Sql, string Checksum);

    [GeneratedRegex(@"^(\d{3})_[A-Za-z0-9_-]+\.sql$")]
    private static partial Regex MigrationFileName();

    // MED-556: same shape the TenantConnectionFactory whitelists for tenant schemas.
    [GeneratedRegex(@"^org_[A-Za-z0-9_]+$")]
    private static partial Regex TenantSchemaName();
}