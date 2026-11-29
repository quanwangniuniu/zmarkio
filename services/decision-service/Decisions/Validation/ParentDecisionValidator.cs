using Npgsql;

namespace DecisionService.Decisions.Validation;

internal static class ParentDecisionValidator
{
    public static async Task ValidateAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        int decisionId,
        int projectId,
        int[] parentIds,
        CancellationToken ct)
    {
        if (parentIds.Contains(decisionId))
        {
            throw new DecisionValidationException("parentDecisionIds",
                $"Decision {decisionId} cannot be its own parent.");
        }

        if (parentIds.Length > 0)
        {
            using var validationCommand = connection.CreateCommand();
            validationCommand.Transaction = transaction;
            validationCommand.CommandText = """
                SELECT id FROM decisions
                WHERE id = ANY(@parent_ids) AND project_id = @project_id AND is_deleted = false
                ORDER BY id
                FOR SHARE
                """;
            validationCommand.Parameters.AddWithValue("parent_ids", parentIds);
            validationCommand.Parameters.AddWithValue("project_id", projectId);
            var validIds = new HashSet<int>();
            // Keep parents valid until the transaction has finished writing their edges.
            await using (var reader = await validationCommand.ExecuteReaderAsync(ct))
            {
                while (await reader.ReadAsync(ct))
                {
                    validIds.Add(reader.GetInt32(0));
                }
            }
            foreach (var parentId in parentIds)
            {
                if (!validIds.Contains(parentId))
                {
                    throw new DecisionValidationException("parentDecisionIds",
                        $"Decision {parentId} does not exist in this project.");
                }
            }
        }
    }
}
