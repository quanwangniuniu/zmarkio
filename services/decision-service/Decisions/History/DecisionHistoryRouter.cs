using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions.History;

public static class DecisionHistoryRouter
{
    public static void MapDecisionHistoryRoutes(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/decisions");
        group.MapGet("/{decisionId:int}/history", ListHistory);
    }

    private static async Task<IResult> ListHistory(
        int decisionId,
        [FromQuery(Name = "project_id")] int projectId,
        HttpRequest request,
        [FromServices] IDecisionAccessService accessService,
        [FromServices] IDecisionHistoryOperations operations,
        CancellationToken cancellationToken)
    {
        var access = await accessService.AuthorizeAsync(request, projectId, DecisionAccessAction.View, cancellationToken);
        // History is a secondary card on the detail page: without access it shows empty instead of failing.
        if (access is not { Allowed: true })
        {
            return Results.Ok(Array.Empty<DecisionHistoryItemDto>());
        }
        try
        {
            return Results.Ok(await operations.ListHistoryAsync(decisionId, projectId));
        }
        catch (DecisionValidationException ex)
        {
            return Results.BadRequest(new Dictionary<string, string[]> { [ex.Field] = [ex.Message] });
        }
    }
}
