/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Ide;
using Newtonsoft.Json;
using System.ComponentModel.DataAnnotations;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Mcp.Tools;

internal sealed class RemoveProjectDependencyArgs
{
    [Required, JsonProperty("project_name")]
    [Description("Project whose dependencies to change.")]
    public string ProjectName { get; set; }

    [Required, JsonProperty("depends_on")]
    [Description("The project it depends on.")]
    public string DependsOn { get; set; }
}

/// <summary>MCP tool: remove one solution-level build dependency, keeping the others.</summary>
internal sealed class RemoveProjectDependencyTool : McpTool<RemoveProjectDependencyArgs>
{
    public override string Name => "solution_remove_project_dependency";
    public override string Description =>
        "Remove one solution-level dependency from a project (Visual Studio's Project " +
        "Dependencies dialog), keeping the others. A dependency implied by a project reference " +
        "cannot be removed here: ok=false says so, and only removing the reference drops it. One " +
        "that is not there changes nothing. Saves the solution and returns the project's " +
        "resulting { name, depends_on, implied }.";

    public override bool Destructive => true;
    public override bool Idempotent => true;

    protected override async Task<object> InvokeAsync(RemoveProjectDependencyArgs args)
    {
        var r = await IdeContextService.Instance.ChangeProjectDependencyAsync(args.ProjectName, args.DependsOn, add: false);
        return new
        {
            ok = r.Ok,
            project = r.Project is { } p ? new { name = p.Name, depends_on = p.DependsOn, implied = p.Implied } : null,
            reason = r.Reason,
        };
    }
}
