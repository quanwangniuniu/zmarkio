using System.Text.Json;
using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions;

[ApiController]
[Route("api/decisions")]
public sealed class DecisionSignalsController(DecisionSignalService signals) : ControllerBase
{
    [HttpGet("{lookup}/signals")]
    public async Task<ActionResult<DecisionSignalListResponse>> ListSignals([FromRoute] string lookup, CancellationToken cancellationToken)
    {
        var existing = await signals.GetAsync(lookup, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await signals.AuthorizeAsync(Request, existing, DecisionAccessAction.View, cancellationToken);
        return access is { Allowed: true }
            ? Ok(await signals.ListSignalsAsync(lookup, cancellationToken))
            : DecisionAccessResponses.UnauthorizedOrForbidden(access);
    }

    [HttpPost("{lookup}/signals")]
    public async Task<ActionResult<DecisionSignalDto>> CreateSignal([FromRoute] string lookup, [FromBody] DecisionSignalInput input, CancellationToken cancellationToken)
    {
        var existing = await signals.GetAsync(lookup, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await signals.AuthorizeAsync(Request, existing, DecisionAccessAction.Edit, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }
        if (!DecisionPermissionPolicy.CanEditDraftSignals(existing, access))
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { detail = "Signals can only be changed by the draft owner." });
        }
        try
        {
            var signal = await signals.CreateSignalAsync(lookup, access.UserId, input, cancellationToken);
            return signal is null ? BadRequest(new { detail = "Signal could not be created." }) : Created($"/api/decisions/{lookup}/signals/{signal.Id}", signal);
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = new[] { ex.Message } });
        }
    }

    [HttpPatch("{lookup}/signals/{signalId:int}")]
    public async Task<ActionResult<DecisionSignalDto>> UpdateSignal([FromRoute] string lookup, [FromRoute] int signalId, [FromBody] JsonElement body, CancellationToken cancellationToken)
    {
        var existing = await signals.GetAsync(lookup, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await signals.AuthorizeAsync(Request, existing, DecisionAccessAction.Edit, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }
        if (!DecisionPermissionPolicy.CanEditDraftSignals(existing, access))
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { detail = "Signals can only be changed by the draft owner." });
        }
        if (!DecisionSignalPatch.TryParse(body, out var patch, out var error))
        {
            return BadRequest(new { detail = error });
        }
        try
        {
            var signal = await signals.UpdateSignalAsync(lookup, signalId, patch!, cancellationToken);
            return signal is null ? NotFound(new { detail = "Not found." }) : Ok(signal);
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = new[] { ex.Message } });
        }
    }

    [HttpDelete("{lookup}/signals/{signalId:int}")]
    public async Task<IActionResult> DeleteSignal([FromRoute] string lookup, [FromRoute] int signalId, CancellationToken cancellationToken)
    {
        var existing = await signals.GetAsync(lookup, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await signals.AuthorizeAsync(Request, existing, DecisionAccessAction.Edit, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }
        if (!DecisionPermissionPolicy.CanEditDraftSignals(existing, access))
        {
            return StatusCode(StatusCodes.Status403Forbidden, new { detail = "Signals can only be changed by the draft owner." });
        }
        return await signals.DeleteSignalAsync(lookup, signalId, cancellationToken) ? NoContent() : NotFound(new { detail = "Not found." });
    }
}
