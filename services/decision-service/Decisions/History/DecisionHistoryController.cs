using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;

namespace DecisionService.Decisions.History;

[ApiController]
[Route("api/decisions")]
public sealed class DecisionHistoryController(
    IDecisionAccessService accessService, IDecisionHistoryOperations operations) : ControllerBase
{
    [HttpGet("{decisionId:int}/history")]
    public async Task<ActionResult<IReadOnlyList<DecisionHistoryItemDto>>> ListHistory(
        [FromRoute] int decisionId,
        [FromQuery(Name = "project_id"), BindRequired] int projectId,
        CancellationToken cancellationToken)
    {
        var access = await accessService.AuthorizeAsync(Request, projectId, DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }
        return Ok(await operations.ListHistoryAsync(decisionId, projectId, cancellationToken));
    }
}
