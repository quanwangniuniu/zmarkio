using DecisionService.Decisions;
using Microsoft.AspNetCore.Mvc;

namespace DecisionService.Playbooks;

[ApiController]
[Route("api/decisions/playbooks")]
public sealed class DecisionPlaybooksController(IPlaybookRepository repository, IDecisionAccessService accessService) : ControllerBase
{
    // Anyone who can view decisions in the project can list playbooks.
    [HttpGet]
    public async Task<ActionResult<PlaybookListResponse>> List(
        [FromQuery(Name = "include_archived")] bool includeArchived,
        CancellationToken cancellationToken)
    {
        var projectId = ProjectId();
        if (projectId is null)
        {
            return BadRequest(new { project_id = "Project context is required." });
        }

        var access = await Authorize(projectId, DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        var items = await repository.ListAsync(projectId, includeArchived, cancellationToken);
        return Ok(new PlaybookListResponse(items));
    }

    [HttpGet("usage")]
    public async Task<ActionResult<IReadOnlyList<PlaybookUsageDto>>> Usage(CancellationToken cancellationToken)
    {
        var projectId = ProjectId();
        if (projectId is null)
        {
            return BadRequest(new { project_id = "Project context is required." });
        }

        var access = await Authorize(projectId, DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        var items = await repository.UsageAsync(projectId, cancellationToken);
        return Ok(items);
    }

    [HttpGet("{id:int}")]
    public async Task<ActionResult<DecisionPlaybookDto>> Retrieve([FromRoute] int id, CancellationToken cancellationToken)
    {
        var playbook = await repository.GetAsync(id, cancellationToken);
        if (playbook is null)
        {
            return NotFound(new { detail = "Not found." });
        }

        var access = await Authorize(playbook.ProjectId ?? ProjectId(), DecisionAccessAction.View, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        return Ok(playbook);
    }

    // Managing playbooks requires Approve; Editors can only use them.
    [HttpPost]
    public async Task<ActionResult<DecisionPlaybookDto>> Create([FromBody] SavePlaybookRequest request, CancellationToken cancellationToken)
    {
        var projectId = ProjectId();
        if (projectId is null)
        {
            return BadRequest(new { project_id = "Project context is required." });
        }

        var access = await Authorize(projectId, DecisionAccessAction.Approve, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        try
        {
            var playbook = await repository.CreateAsync(projectId, access.UserId, request, cancellationToken);
            return Created($"/api/decisions/playbooks/{playbook.Id}", playbook);
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = new[] { ex.Message } });
        }
    }

    [HttpPut("{id:int}")]
    public async Task<ActionResult<DecisionPlaybookDto>> Update(
        [FromRoute] int id,
        [FromBody] SavePlaybookRequest request,
        CancellationToken cancellationToken)
    {
        var existing = await repository.GetAsync(id, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }

        var access = await Authorize(existing.ProjectId ?? ProjectId(), DecisionAccessAction.Approve, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        try
        {
            var playbook = await repository.UpdateAsync(id, ProjectId(), request, cancellationToken);
            if (playbook is null)
            {
                return NotFound(new { detail = "Not found." });
            }

            return Ok(playbook);
        }
        catch (DecisionValidationException ex)
        {
            return BadRequest(new Dictionary<string, string[]> { [ex.Field] = new[] { ex.Message } });
        }
    }

    // Archived playbooks cannot start new drafts, but decisions that already reference them keep the link.
    [HttpPost("{id:int}/archive")]
    public async Task<ActionResult<DecisionPlaybookDto>> Archive([FromRoute] int id, CancellationToken cancellationToken)
    {
        var existing = await repository.GetAsync(id, cancellationToken);
        if (existing is null)
        {
            return NotFound(new { detail = "Not found." });
        }

        var access = await Authorize(existing.ProjectId ?? ProjectId(), DecisionAccessAction.Approve, cancellationToken);
        if (access is not { Allowed: true })
        {
            return DecisionAccessResponses.UnauthorizedOrForbidden(access);
        }

        var playbook = await repository.ArchiveAsync(id, cancellationToken);
        if (playbook is null)
        {
            return NotFound(new { detail = "Not found." });
        }

        return Ok(playbook);
    }

    private Task<DecisionAccessContext?> Authorize(int? projectId, DecisionAccessAction action, CancellationToken cancellationToken)
    {
        return accessService.AuthorizeAsync(Request, projectId, action, cancellationToken);
    }

    private int? ProjectId()
    {
        var rawValue = Request.Headers.TryGetValue("x-project-id", out var headerValue)
            ? headerValue.ToString()
            : Request.Query["project_id"].ToString();

        return int.TryParse(rawValue, out var projectId) ? projectId : null;
    }
}