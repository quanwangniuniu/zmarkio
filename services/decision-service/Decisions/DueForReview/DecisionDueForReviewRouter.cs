using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions.DueForReview;

public static class DecisionDueForReviewRouter
{
    public static void MapDecisionDueForReviewRoutes(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/decisions");
        group.MapGet("/due_for_review", ListDueForReview);
    }

    private static async Task<IResult> ListDueForReview(
        [FromQuery(Name = "project_id")] int projectId,
        HttpRequest request,
        [FromServices] IDecisionAccessService accessService,
        [FromServices] PostgresDecisionDueForReviewRepository repository,
        CancellationToken cancellationToken,
        [FromQuery] int pageSize = 20,
        [FromQuery] string? pageToken = null)
    {
        var access = await accessService.AuthorizeAsync(request, projectId, DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            var error = DecisionAccessResponses.UnauthorizedOrForbidden(access);
            return Results.Json(error.Value, statusCode: error.StatusCode);
        }

        try
        {
            if (projectId <= 0)
            {
                throw new DecisionValidationException("project_id", "Project id must be positive.");
            }
            var page = await repository.ListAsync(projectId, DateTimeOffset.UtcNow, pageSize, pageToken, cancellationToken);
            return Results.Ok(page);
        }
        catch (DecisionValidationException ex)
        {
            return Results.BadRequest(new Dictionary<string, string[]> { [ex.Field] = [ex.Message] });
        }
    }
}
