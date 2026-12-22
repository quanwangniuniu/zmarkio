using DecisionService.Decisions;
using Npgsql;
using NpgsqlTypes;

namespace DecisionService.Playbooks;

public sealed class PostgresPlaybookRepository(TenantConnectionFactory connections) : IPlaybookRepository
{
    public async Task<IReadOnlyList<DecisionPlaybookDto>> ListAsync(int? projectId, bool includeArchived, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        return await LoadAsync(session, null, includeArchived, projectId, ct);
    }

    public async Task<DecisionPlaybookDto?> GetAsync(int id, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        return (await LoadAsync(session, id, true, null, ct)).SingleOrDefault();
    }

    public async Task<DecisionPlaybookDto> CreateAsync(int? projectId, int? actorId, SavePlaybookRequest request, CancellationToken ct)
    {
        var normalized = PlaybookValidation.Normalize(request);
        var now = DateTimeOffset.UtcNow;

        await using var session = await connections.OpenAsync(ct);
        int id;
        await using (var insert = session.Connection.CreateCommand())
        {
            insert.Transaction = session.Transaction;
            insert.CommandText = """
                INSERT INTO decision_playbooks (
                    created_at, updated_at, project_id, name, topic,
                    default_risk_level, reasoning_prompt, always_requires_approval, created_by_id
                )
                VALUES (@now, @now, @project_id, @name, @topic, @risk, @reasoning, @approval, @actor)
                RETURNING id
                """;
            insert.Parameters.AddWithValue("now", now);
            AddNullableInteger(insert, "project_id", request.OrgWide ? null : projectId);
            insert.Parameters.AddWithValue("name", normalized.Name);
            insert.Parameters.AddWithValue("topic", normalized.Topic);
            AddNullableText(insert, "risk", normalized.DefaultRiskLevel?.ToString());
            AddNullableText(insert, "reasoning", normalized.ReasoningPrompt);
            insert.Parameters.AddWithValue("approval", normalized.AlwaysRequiresApproval);
            AddNullableInteger(insert, "actor", actorId);
            id = Convert.ToInt32(await insert.ExecuteScalarAsync(ct));
        }

        await ReplaceChildrenAsync(session, id, normalized, now, ct);
        var created = (await LoadAsync(session, id, true, null, ct)).Single();
        await session.CommitAsync();
        return created;
    }

    public async Task<DecisionPlaybookDto?> UpdateAsync(int id, int? projectId, SavePlaybookRequest request, CancellationToken ct)
    {
        var normalized = PlaybookValidation.Normalize(request);
        var now = DateTimeOffset.UtcNow;

        await using var session = await connections.OpenAsync(ct);
        int affected;
        await using (var update = session.Connection.CreateCommand())
        {
            update.Transaction = session.Transaction;
            update.CommandText = """
                UPDATE decision_playbooks
                SET updated_at = @now,
                    project_id = CASE WHEN @org_wide THEN NULL ELSE COALESCE(@project_id, project_id) END,
                    name = @name,
                    topic = @topic,
                    default_risk_level = @risk,
                    reasoning_prompt = @reasoning,
                    always_requires_approval = @approval
                WHERE id = @id
                """;
            update.Parameters.AddWithValue("now", now);
            update.Parameters.AddWithValue("org_wide", request.OrgWide);
            AddNullableInteger(update, "project_id", projectId);
            update.Parameters.AddWithValue("name", normalized.Name);
            update.Parameters.AddWithValue("topic", normalized.Topic);
            AddNullableText(update, "risk", normalized.DefaultRiskLevel?.ToString());
            AddNullableText(update, "reasoning", normalized.ReasoningPrompt);
            update.Parameters.AddWithValue("approval", normalized.AlwaysRequiresApproval);
            update.Parameters.AddWithValue("id", id);
            affected = await update.ExecuteNonQueryAsync(ct);
        }

        if (affected == 0)
        {
            return null;
        }

        await ReplaceChildrenAsync(session, id, normalized, now, ct);
        var updated = (await LoadAsync(session, id, true, null, ct)).Single();
        await session.CommitAsync();
        return updated;
    }

    public async Task<DecisionPlaybookDto?> ArchiveAsync(int id, CancellationToken ct)
    {
        var now = DateTimeOffset.UtcNow;

        await using var session = await connections.OpenAsync(ct);
        int affected;
        await using (var archive = session.Connection.CreateCommand())
        {
            archive.Transaction = session.Transaction;
            archive.CommandText = """
                UPDATE decision_playbooks
                SET updated_at = CASE WHEN archived_at IS NULL THEN @now ELSE updated_at END,
                    archived_at = COALESCE(archived_at, @now)
                WHERE id = @id
                """;
            archive.Parameters.AddWithValue("now", now);
            archive.Parameters.AddWithValue("id", id);
            affected = await archive.ExecuteNonQueryAsync(ct);
        }

        if (affected == 0)
        {
            return null;
        }

        var archived = (await LoadAsync(session, id, true, null, ct)).Single();
        await session.CommitAsync();
        return archived;
    }

    public async Task<IReadOnlyList<PlaybookUsageDto>> UsageAsync(int? projectId, CancellationToken ct)
    {
        await using var session = await connections.OpenAsync(ct);
        await using var command = session.Connection.CreateCommand();
        command.Transaction = session.Transaction;
        // The condition d.is_deleted = false must go in the ON clause, not in WHERE:
// putting it in WHERE would filter out playbooks that have no decisions, and the LEFT JOIN would degrade into an INNER JOIN.
        command.CommandText = """
            SELECT
                p.id,
                p.name,
                COUNT(d.id) AS decision_count,
                COUNT(d.id) FILTER (WHERE d.status = 'REVIEWED') AS reviewed_count
            FROM decision_playbooks p
            LEFT JOIN decisions d ON d.playbook_id = p.id AND d.is_deleted = false
            WHERE (@project_id IS NULL OR p.project_id IS NULL OR p.project_id = @project_id)
            GROUP BY p.id, p.name
            ORDER BY lower(p.name), p.id
            """;
        AddNullableInteger(command, "project_id", projectId);

        var items = new List<PlaybookUsageDto>();
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            items.Add(new PlaybookUsageDto(
                reader.GetInt32(0),
                reader.GetString(1),
                (int)reader.GetInt64(2),
                (int)reader.GetInt64(3)
            ));
        }

        return items;
    }

    // Load the playbooks, then their options and required signals, and assemble the full DTOs.
// A connection can only have one open reader at a time, so the three queries run one after another.
    private static async Task<List<DecisionPlaybookDto>> LoadAsync(
        TenantSession session,
        int? id,
        bool includeArchived,
        int? projectId,
        CancellationToken ct)
    {
        var playbooks = new List<DecisionPlaybookDto>();

        await using (var command = session.Connection.CreateCommand())
        {
            command.Transaction = session.Transaction;
            command.CommandText = """
                SELECT
                    id, project_id, name, topic, default_risk_level, reasoning_prompt,
                    always_requires_approval, created_by_id, created_at, updated_at, archived_at
                FROM decision_playbooks
                WHERE (@id IS NULL OR id = @id)
                  AND (@include_archived OR archived_at IS NULL)
                  AND (@project_id IS NULL OR project_id IS NULL OR project_id = @project_id)
                ORDER BY lower(name), id
                """;
            AddNullableInteger(command, "id", id);
            command.Parameters.AddWithValue("include_archived", includeArchived);
            AddNullableInteger(command, "project_id", projectId);

            await using var reader = await command.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                playbooks.Add(new DecisionPlaybookDto(
                    reader.GetInt32(0),
                    NullableInt(reader, 1),
                    reader.GetString(2),
                    reader.GetString(3),
                    ParseRisk(NullableString(reader, 4)),
                    NullableString(reader, 5),
                    reader.GetBoolean(6),
                    NullableInt(reader, 7),
                    reader.GetFieldValue<DateTimeOffset>(8),
                    reader.GetFieldValue<DateTimeOffset>(9),
                    NullableTime(reader, 10),
                    new List<PlaybookOptionDto>(),
                    new List<PlaybookRequiredSignalDto>()
                ));
            }
        }

        if (playbooks.Count == 0)
        {
            return playbooks;
        }

        var ids = playbooks.Select(playbook => playbook.Id).ToArray();
        var options = new Dictionary<int, List<PlaybookOptionDto>>();
        var signals = new Dictionary<int, List<PlaybookRequiredSignalDto>>();

        await using (var command = session.Connection.CreateCommand())
        {
            command.Transaction = session.Transaction;
            command.CommandText = """
                SELECT id, playbook_id, text, "order"
                FROM decision_playbook_options
                WHERE playbook_id = ANY(@ids)
                ORDER BY playbook_id, "order", id
                """;
            command.Parameters.AddWithValue("ids", ids);

            await using var reader = await command.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                var playbookId = reader.GetInt32(1);
                if (!options.TryGetValue(playbookId, out var list))
                {
                    list = new List<PlaybookOptionDto>();
                    options[playbookId] = list;
                }
                list.Add(new PlaybookOptionDto(reader.GetInt32(0), reader.GetString(2), reader.GetInt32(3)));
            }
        }

        await using (var command = session.Connection.CreateCommand())
        {
            command.Transaction = session.Transaction;
            command.CommandText = """
                SELECT id, playbook_id, metric, period
                FROM decision_playbook_required_signals
                WHERE playbook_id = ANY(@ids)
                ORDER BY playbook_id, id
                """;
            command.Parameters.AddWithValue("ids", ids);

            await using var reader = await command.ExecuteReaderAsync(ct);
            while (await reader.ReadAsync(ct))
            {
                var playbookId = reader.GetInt32(1);
                if (!signals.TryGetValue(playbookId, out var list))
                {
                    list = new List<PlaybookRequiredSignalDto>();
                    signals[playbookId] = list;
                }
                list.Add(new PlaybookRequiredSignalDto(reader.GetInt32(0), reader.GetString(2), reader.GetString(3)));
            }
        }

        return playbooks
            .Select(playbook => playbook with
            {
                Options = RowsFor(options, playbook.Id),
                RequiredSignals = RowsFor(signals, playbook.Id)
            })
            .ToList();
    }

    // On update, options and required signals are replaced as a whole: delete the old rows, then insert the new ones.
    private static async Task ReplaceChildrenAsync(
        TenantSession session,
        int playbookId,
        NormalizedPlaybook playbook,
        DateTimeOffset now,
        CancellationToken ct)
    {
        await using (var delete = session.Connection.CreateCommand())
        {
            delete.Transaction = session.Transaction;
            delete.CommandText = """
                DELETE FROM decision_playbook_options WHERE playbook_id = @playbook_id;
                DELETE FROM decision_playbook_required_signals WHERE playbook_id = @playbook_id
                """;
            delete.Parameters.AddWithValue("playbook_id", playbookId);
            await delete.ExecuteNonQueryAsync(ct);
        }

        foreach (var option in playbook.Options)
        {
            await using var insert = session.Connection.CreateCommand();
            insert.Transaction = session.Transaction;
            insert.CommandText = """
                INSERT INTO decision_playbook_options (created_at, updated_at, playbook_id, text, "order")
                VALUES (@now, @now, @playbook_id, @text, @order)
                """;
            insert.Parameters.AddWithValue("now", now);
            insert.Parameters.AddWithValue("playbook_id", playbookId);
            insert.Parameters.AddWithValue("text", option.Text);
            insert.Parameters.AddWithValue("order", option.Order);
            await insert.ExecuteNonQueryAsync(ct);
        }

        foreach (var signal in playbook.RequiredSignals)
        {
            await using var insert = session.Connection.CreateCommand();
            insert.Transaction = session.Transaction;
            insert.CommandText = """
                INSERT INTO decision_playbook_required_signals (created_at, updated_at, playbook_id, metric, period)
                VALUES (@now, @now, @playbook_id, @metric, @period)
                """;
            insert.Parameters.AddWithValue("now", now);
            insert.Parameters.AddWithValue("playbook_id", playbookId);
            insert.Parameters.AddWithValue("metric", signal.Metric);
            insert.Parameters.AddWithValue("period", signal.Period);
            await insert.ExecuteNonQueryAsync(ct);
        }
    }

    private static IReadOnlyList<T> RowsFor<T>(Dictionary<int, List<T>> map, int playbookId)
    {
        return map.TryGetValue(playbookId, out var rows) ? rows : new List<T>();
    }

    private static void AddNullableInteger(NpgsqlCommand command, string name, int? value)
    {
        command.Parameters.Add(new NpgsqlParameter(name, NpgsqlDbType.Integer)
        {
            Value = (object?)value ?? DBNull.Value
        });
    }

    private static void AddNullableText(NpgsqlCommand command, string name, string? value)
    {
        command.Parameters.Add(new NpgsqlParameter(name, NpgsqlDbType.Text)
        {
            Value = (object?)value ?? DBNull.Value
        });
    }

    private static string? NullableString(NpgsqlDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
    }

    private static int? NullableInt(NpgsqlDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetInt32(ordinal);
    }

    private static DateTimeOffset? NullableTime(NpgsqlDataReader reader, int ordinal)
    {
        return reader.IsDBNull(ordinal) ? null : reader.GetFieldValue<DateTimeOffset>(ordinal);
    }

    private static DecisionRiskLevel? ParseRisk(string? value)
    {
        return Enum.TryParse<DecisionRiskLevel>(value, true, out var risk) ? risk : null;
    }
}