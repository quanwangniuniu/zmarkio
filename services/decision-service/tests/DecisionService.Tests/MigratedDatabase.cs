using DecisionService.Decisions;
using DecisionService.Decisions.Relationships;

namespace DecisionService.Tests;

internal static class MigratedDatabase
{
    public static DecisionRelationshipService Relationships(TenantConnectionFactory connections) =>
        new(connections, new PostgresDecisionRelationshipRepository());
}
