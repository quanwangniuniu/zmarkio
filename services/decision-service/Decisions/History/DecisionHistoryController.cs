using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions.History;

[ApiController]
[Route("api/decisions")]
public sealed class DecisionHistoryController(
    IDecisionRepository repository, IDecisionAccessService accessService, IDecisionHistoryOperations operations) : ControllerBase
{
    [HttpGet("{lookup}/history")]
    public async Task<ActionResult<IReadOnlyList<DecisionHistoryItemDto>>> ListHistory([FromRoute] string lookup, CancellationToken cancellationToken)
    {
        var existing = await repository.GetAsync(lookup, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await accessService.AuthorizeAsync(Request, existing.ProjectId ?? ProjectId(), DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }
        return Ok(await operations.ListHistoryAsync(existing.Id, cancellationToken));
    }

    private int? ProjectId()
    {
        var rawValue = Request.Headers.TryGetValue("x-project-id", out var headerValue)
            ? headerValue.ToString()
            : Request.Query["project_id"].ToString();

        return int.TryParse(rawValue, out var projectId) ? projectId : null;
    }
}
