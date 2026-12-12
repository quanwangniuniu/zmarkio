using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Decisions;

[ApiController]
[Route("api/decisions/export")]
public sealed class DecisionExportController(IDecisionAccessService accessService,
    DecisionExportService exportService) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Export(
        [FromQuery(Name = "project_id")] int? projectId,
        [FromQuery] DecisionStatus? status,
        [FromQuery(Name = "risk_level")] DecisionRiskLevel? riskLevel = null,
        [FromQuery(Name = "committed_from")] DateTimeOffset? committedFrom = null,
        [FromQuery(Name = "committed_to")] DateTimeOffset? committedTo = null,
        CancellationToken cancellationToken = default)
    {
        if (projectId is null or <= 0)
        {
            return BadRequest(new { project_id = "A positive project ID is required." });
        }

        var access = await accessService.AuthorizeAsync(
            Request, projectId, DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        if (committedFrom is { } from && committedTo is { } to && from > to)
        {
            return BadRequest(new
            {
                committed_to = "Must be on or after committed_from."
            });

        }

        var authorizedProjectId = access.ProjectId ?? projectId.Value;
        var filters = new DecisionFilters(
            Status: status,
            RiskLevel: riskLevel,
            CommittedFrom: committedFrom,
            CommittedTo: committedTo);

        Response.ContentType = "text/csv; charset=utf-8";
        Response.Headers.ContentDisposition =
            $"attachment; filename=decision-log-{authorizedProjectId}.csv";
        Response.Headers.CacheControl = "no-store";
        Response.Headers["X-Accel-Buffering"] = "no";

        await exportService.WriteCsvAsync(
            authorizedProjectId, filters, Response.BodyWriter, cancellationToken);

        return new EmptyResult();
    }
}
