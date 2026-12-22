using Microsoft.AspNetCore.Mvc;
using DecisionService.Playbooks;

namespace DecisionService.Decisions;

[ApiController]
[Route("api/decisions/drafts")]
public sealed class DecisionDraftsController(IDecisionRepository repository, IDecisionAccessService accessService, IPlaybookRepository playbooks) : ControllerBase
{
    [HttpPost]
    public async Task<ActionResult<DecisionDetailDto>> Create([FromBody] CreateDecisionDraftRequest request, CancellationToken cancellationToken)
    {
        var projectId = ProjectId();
        if (projectId is null)
        {
            return BadRequest(new { project_id = "Project context is required." });
        }

        var access = await accessService.AuthorizeAsync(Request, projectId, DecisionAccessAction.Edit, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

            // When a playbook is referenced, validate it and prefill the blank draft fields from it.
        if (request.PlaybookId is not null)
        {
            var playbook = await playbooks.GetAsync(request.PlaybookId.Value, cancellationToken);

            // A playbook is usable only if it is org-wide or belongs to this project.
            if (playbook is null || (playbook.ProjectId is not null && playbook.ProjectId != projectId))
            {
                return BadRequest(new Dictionary<string, string[]> { ["playbook_id"] = new[] { "Playbook not found." } });
            }

            // Archived playbooks cannot start new drafts (existing decisions keep their reference).
            if (playbook.ArchivedAt is not null)
            {
                return BadRequest(new Dictionary<string, string[]> { ["playbook_id"] = new[] { "Playbook is archived." } });
            }

            // Values sent by the client win; the playbook only fills what is blank.
            request = request with
            {
                Topic = string.IsNullOrWhiteSpace(request.Topic) ? playbook.Topic : request.Topic,
                RiskLevel = request.RiskLevel ?? playbook.DefaultRiskLevel,
                Reasoning = string.IsNullOrWhiteSpace(request.Reasoning) ? playbook.ReasoningPrompt : request.Reasoning,
                Options = request.Options is { Count: > 0 }
                    ? request.Options
                    : playbook.Options
                        .OrderBy(option => option.Order)
                        .Select(option => new DecisionOptionInput(option.Text, false, option.Order))
                        .ToList(),
            };
        }

        try
        {
            var decision = await repository.CreateAsync(projectId, access.UserId, request, cancellationToken);
            return Created($"/api/decisions/drafts/{decision.Id}", decision);
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = new[] { ex.Message } });
        }
    }

    [HttpGet("{lookup}")]
    public async Task<ActionResult<DecisionDetailDto>> Retrieve([FromRoute] string lookup, CancellationToken cancellationToken)
    {
        var decision = await repository.GetAsync(lookup, cancellationToken);
        if (decision is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await accessService.AuthorizeAsync(Request, decision.ProjectId ?? ProjectId(), DecisionAccessAction.View, cancellationToken);
        return access is { Allowed: true } ? Ok(decision) : DecisionAccessResponses.UnauthorizedOrForbidden(access);
    }

    [HttpPatch("{lookup}")]
    public async Task<ActionResult<DecisionDetailDto>> Patch([FromRoute] string lookup, [FromBody] UpdateDecisionDraftRequest request, CancellationToken cancellationToken)
    {
        var existing = await repository.GetAsync(lookup, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }
        var access = await accessService.AuthorizeAsync(Request, existing.ProjectId ?? ProjectId(), DecisionAccessAction.Edit, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }
        if (DecisionAccessResponses.DraftOwnerRequired(existing, request, access) is { } forbidden)
        {
            return forbidden;
        }
        if (request.OriginMeetingId is not null)
        {
            return BadRequest(new Dictionary<string, string[]>
            {
                ["origin_meeting_id"] = new[] { "Meeting origin can only be set when creating a decision." },
            });
        }

        try
        {
            var decision = await repository.UpdateDraftAsync(lookup, access.UserId, request, cancellationToken);
            return decision is null ? BadRequest(new { detail = "Draft decision cannot be updated." }) : Ok(decision);
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = new[] { ex.Message } });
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
