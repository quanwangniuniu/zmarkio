using System.Data;
using Dapper;

namespace DecisionService.Decisions;

internal sealed class PostgresDecisionSignalRepository(TenantConnectionFactory connections)
{
    public async Task<DecisionSignalListResponse> ListSignalsAsync(string lookup, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        var connection = session.Connection;
        var decisionId = await FindDecisionIdAsync(session, lookup, ct);
        return new DecisionSignalListResponse(decisionId is null ? Array.Empty<DecisionSignalDto>() : await ReadSignalsAsync(connection, decisionId.Value, ct, transaction: session.Transaction));
    }

    public async Task<DecisionSignalDto?> CreateSignalAsync(string lookup, int? actorId, DecisionSignalInput input, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        var connection = session.Connection;
        var decisionId = await FindDecisionIdAsync(session, lookup, ct);
        if (decisionId is null)
        {
            return null;
        }

        await EnsureSignalOptionsEnabledAsync(connection, session.Transaction, decisionId.Value, [input], ct);
        var signalId = await InsertSignalAsync(connection, session.Transaction, decisionId.Value,
            actorId, DateTimeOffset.UtcNow, input, ct);
        var created = (await ReadSignalsAsync(connection, decisionId.Value, ct, signalId, session.Transaction)).Single();
        await session.CommitAsync();
        return created;
    }

    public async Task<DecisionSignalDto?> UpdateSignalAsync(string lookup, int signalId, DecisionSignalPatch patch, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        var connection = session.Connection;
        var decisionId = await FindDecisionIdAsync(session, lookup, ct);
        if (decisionId is null)
        {
            return null;
        }

        // The row stays locked through validation and write-back, so a waiting PATCH merges the latest committed values.
        var existing = (await ReadSignalsAsync(connection, decisionId.Value, ct, signalId, session.Transaction, forUpdate: true)).SingleOrDefault();
        if (existing is null)
        {
            return null;
        }

        await EnsureSignalOptionsEnabledAsync(connection, session.Transaction, decisionId.Value, [patch.Input], ct);
        var choices = await connection.QueryAsync<SignalChoiceRow>(new CommandDefinition(
            "SELECT field, code, label FROM public.decision_signal_choices",
            transaction: session.Transaction, cancellationToken: ct));
        var labels = choices.GroupBy(choice => choice.Field).ToDictionary(
            group => group.Key, group => group.ToDictionary(choice => choice.Code, choice => choice.Label));
        var updated = patch.Apply(existing, labels);
        const string sql = """
            UPDATE decision_signals
            SET
                updated_at = @now,
                metric = @metric,
                movement = @movement,
                period = @period,
                comparison = @comparison,
                scope_type = @scope_type,
                scope_value = @scope_value,
                delta_value = @delta_value,
                delta_unit = @delta_unit,
                display_text = @display_text,
                display_text_override = @display_text_override
            WHERE id = @signal_id AND decision_id = @decision_id AND is_deleted = false
            """;
        var parameters = new DynamicParameters();
        parameters.Add("now", updated.UpdatedAt, DbType.DateTimeOffset);
        parameters.Add("signal_id", signalId, DbType.Int32);
        parameters.Add("decision_id", decisionId.Value, DbType.Int32);
        parameters.Add("metric", updated.Metric, DbType.String);
        parameters.Add("movement", updated.Movement, DbType.String);
        parameters.Add("period", updated.Period, DbType.String);
        parameters.Add("comparison", updated.Comparison, DbType.String);
        parameters.Add("scope_type", updated.ScopeType, DbType.String);
        parameters.Add("scope_value", updated.ScopeValue, DbType.String);
        parameters.Add("delta_value", updated.DeltaValue, DbType.Decimal);
        parameters.Add("delta_unit", updated.DeltaUnit, DbType.String);
        parameters.Add("display_text", updated.DisplayText, DbType.String);
        parameters.Add("display_text_override", updated.DisplayTextOverride, DbType.String);
        var affected = await connection.ExecuteAsync(new CommandDefinition(
            sql, parameters, session.Transaction, cancellationToken: ct));
        if (affected == 0)
        {
            return null;
        }
        var saved = (await ReadSignalsAsync(connection, decisionId.Value, ct, signalId, session.Transaction)).Single();
        await session.CommitAsync();
        return saved;
    }

    public async Task<bool> DeleteSignalAsync(string lookup, int signalId, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        var connection = session.Connection;
        var decisionId = await FindDecisionIdAsync(session, lookup, ct);
        if (decisionId is null)
        {
            return false;
        }
        const string sql = """
            UPDATE decision_signals
            SET is_deleted = true, updated_at = @now
            WHERE id = @signal_id AND decision_id = @decision_id AND is_deleted = false
            """;
        var deleted = await connection.ExecuteAsync(new CommandDefinition(sql, new
        {
            now = DateTimeOffset.UtcNow,
            signal_id = signalId,
            decision_id = decisionId.Value,
        }, session.Transaction, cancellationToken: ct)) > 0;
        await session.CommitAsync();
        return deleted;
    }

    internal static async Task ReplaceSignalsAsync(
        IDbConnection connection, IDbTransaction transaction, int decisionId, int? actorId,
        DateTimeOffset now, IReadOnlyList<DecisionSignalInput>? signals, CancellationToken ct)
    {
        await EnsureSignalOptionsEnabledAsync(connection, transaction, decisionId, signals ?? [], ct);
        await connection.ExecuteAsync(new CommandDefinition(
            "DELETE FROM decision_signals WHERE decision_id = @decisionId",
            new { decisionId }, transaction, cancellationToken: ct));

        foreach (var signal in signals ?? [])
        {
            await InsertSignalAsync(connection, transaction, decisionId, actorId, now, signal, ct);
        }
    }

    private static Task<int> InsertSignalAsync(
        IDbConnection connection, IDbTransaction transaction, int decisionId,
        int? actorId, DateTimeOffset now, DecisionSignalInput input, CancellationToken ct)
    {
        var displayText = input.DisplayTextOverride
            ?? string.Join(" ", new[] { input.Metric, input.Movement, input.Period }.Where(value => !string.IsNullOrWhiteSpace(value)));
        const string sql = """
            INSERT INTO decision_signals (
                created_at,
                updated_at,
                is_deleted,
                decision_id,
                author_id,
                metric,
                movement,
                period,
                comparison,
                scope_type,
                scope_value,
                delta_value,
                delta_unit,
                display_text,
                display_text_override
            )
            VALUES (
                @now,
                @now,
                false,
                @decision_id,
                @actor_id,
                @metric,
                @movement,
                @period,
                @comparison,
                @scope_type,
                @scope_value,
                @delta_value,
                @delta_unit,
                @display_text,
                @display_text_override
            )
            RETURNING id::integer
            """;
        return connection.ExecuteScalarAsync<int>(new CommandDefinition(sql, new
        {
            now,
            decision_id = decisionId,
            actor_id = actorId,
            input.Metric,
            input.Movement,
            input.Period,
            Comparison = input.Comparison ?? "NONE",
            scope_type = input.ScopeType,
            scope_value = input.ScopeValue,
            delta_value = input.DeltaValue,
            delta_unit = input.DeltaUnit,
            display_text = displayText,
            display_text_override = input.DisplayTextOverride,
        }, transaction, cancellationToken: ct));
    }

    private static Task<int?> FindDecisionIdAsync(TenantSession session, string lookup, CancellationToken ct)
    {
        var lookupIsId = int.TryParse(lookup, out var id);
        return session.Connection.ExecuteScalarAsync<int?>(new CommandDefinition(
            """
            SELECT id::integer FROM decisions
            WHERE is_deleted = false AND ((@lookupIsId AND id = @id) OR slug = @lookup)
            """,
            new { lookupIsId, id, lookup }, session.Transaction, cancellationToken: ct));
    }

    internal static async Task<IReadOnlyList<DecisionSignalDto>> ReadSignalsAsync(
        IDbConnection connection, int decisionId, CancellationToken ct, int? signalId = null,
        IDbTransaction? transaction = null, bool forUpdate = false)
    {
        const string sql = """
            SELECT id::integer AS Id, decision_id::integer AS DecisionId, author_id::integer AS AuthorId,
                created_at AS CreatedAt, updated_at AS UpdatedAt, metric, movement, period,
                COALESCE(comparison, 'NONE') AS Comparison, scope_type AS ScopeType,
                scope_value AS ScopeValue, delta_value AS DeltaValue, delta_unit AS DeltaUnit,
                COALESCE(display_text, '') AS DisplayText, display_text_override AS DisplayTextOverride
            FROM decision_signals
            WHERE decision_id = @decisionId AND is_deleted = false
                AND (@signalId IS NULL OR id = @signalId)
            ORDER BY created_at DESC, id DESC
            """;
        var rows = await connection.QueryAsync<SignalRow>(new CommandDefinition(
            forUpdate ? sql + " FOR UPDATE" : sql, new { decisionId, signalId }, transaction, cancellationToken: ct));
        return rows.Select(row => row.ToDto()).ToList();
    }

    // The PostgreSQL driver returns timestamptz as UTC DateTime.
    private sealed record SignalChoiceRow(string Field, string Code, string Label);

    private sealed record SignalRow(
        int Id, int DecisionId, int? AuthorId, DateTime CreatedAt, DateTime UpdatedAt,
        string? Metric, string? Movement, string? Period, string Comparison, string? ScopeType,
        string? ScopeValue, decimal? DeltaValue, string? DeltaUnit, string DisplayText,
        string? DisplayTextOverride)
    {
        public DecisionSignalDto ToDto() => new(Id, DecisionId, AuthorId,
            new DateTimeOffset(CreatedAt, TimeSpan.Zero), new DateTimeOffset(UpdatedAt, TimeSpan.Zero),
            Metric, Movement, Period, Comparison, ScopeType, ScopeValue, DeltaValue, DeltaUnit,
            DisplayText, DisplayTextOverride);
    }

    private static readonly (string Field, string Column, Func<DecisionSignalInput, string?> Value)[] SignalOptionFields =
    [
        ("signal_metric", "metric", signal => signal.Metric),
        ("signal_movement", "movement", signal => signal.Movement),
        ("signal_period", "period", signal => signal.Period),
    ];

    private static async Task EnsureSignalOptionsEnabledAsync(
        IDbConnection connection,
        IDbTransaction? transaction,
        int decisionId,
        IEnumerable<DecisionSignalInput> signals,
        CancellationToken ct
    )
    {
        var requested = signals
            .SelectMany(signal => SignalOptionFields.Select(option => (option.Field, Value: option.Value(signal))))
            .Where(item => !string.IsNullOrWhiteSpace(item.Value))
            .Distinct()
            .ToList();
        if (requested.Count == 0)
        {
            return;
        }

        const string sql = """
            SELECT o.field
            FROM config."option" o
            JOIN decisions d ON d.id = @decision_id AND d.project_id = o.project_id
            JOIN core_project p ON p.id = d.project_id AND p.organization_id = o.organization_id
            WHERE o.module = 'decisions'
              AND o.enabled = false
              AND (o.field, o.value) IN (SELECT * FROM unnest(@fields::text[], @values::text[]))
              AND NOT EXISTS (
                  SELECT 1
                  FROM decision_signals s
                  WHERE s.decision_id = d.id
                    AND s.is_deleted = false
                    AND CASE o.field
                        WHEN 'signal_metric' THEN s.metric
                        WHEN 'signal_movement' THEN s.movement
                        ELSE s.period
                    END = o.value
              )
            LIMIT 1
            """;
        var field = await connection.ExecuteScalarAsync<string?>(new CommandDefinition(sql, new
        {
            decision_id = decisionId,
            fields = requested.Select(item => item.Field).ToArray(),
            values = requested.Select(item => item.Value!).ToArray(),
        }, transaction, cancellationToken: ct));
        if (field is not null)
        {
            throw new DecisionValidationException(
                SignalOptionFields.First(option => option.Field == field).Column,
                "This option is disabled for this project.");
        }
    }
}
