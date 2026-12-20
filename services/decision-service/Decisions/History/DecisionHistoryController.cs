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
        // History is a secondary card on the detail page: without access it shows empty instead of failing.
        if (access is not { Allowed: true })
        {
            return Ok(Array.Empty<DecisionHistoryItemDto>());
        }
        return Ok(await operations.ListHistoryAsync(decisionId, projectId, cancellationToken));
    }
}
