using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions.DueForReview;

[ApiController]
[Route("api/decisions/due_for_review")]
public sealed class DecisionDueForReviewController(IDecisionRepository repository, IDecisionAccessService accessService) : ControllerBase
{
    [HttpGet]
    public async Task<ActionResult<DecisionDueForReviewResponse>> ListDueForReview(
        [FromQuery] int? projectId, [FromQuery] int pageSize = 20, [FromQuery] string? pageToken = null,
        CancellationToken cancellationToken = default)
    {
        projectId ??= ProjectId();
        var access = await accessService.AuthorizeAsync(Request, projectId, DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);

        if ((access.ProjectId ?? projectId) is not int project)
            return BadRequest(new { project_id = "Project context is required." });

        try
        {
            return Ok(await repository.ListDueForReviewAsync(project, DateTimeOffset.UtcNow, pageSize, pageToken, cancellationToken));
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = [ex.Message] });
        }
    }

    private int? ProjectId()
    {
        var rawValue = Request.Headers.TryGetValue("x-project-id", out var headerValue)
            ? headerValue.ToString()
            : Request.Query["project_id"].ToString();

        return int.TryParse(rawValue, out var projectId) ? projectId : null;
    }
}
