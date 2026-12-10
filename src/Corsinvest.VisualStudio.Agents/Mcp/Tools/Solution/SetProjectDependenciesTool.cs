/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Ide;
using Newtonsoft.Json;
using System.ComponentModel.DataAnnotations;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Mcp.Tools;

internal sealed class SetProjectDependenciesArgs
{
    [Required, JsonProperty("project_name")]
    [Description("Project whose dependencies to set.")]
    public string ProjectName { get; set; }

    [Required, JsonProperty("depends_on")]
    [Description("Projects that must build before it. Replaces the current list; empty clears it.")]
    public string[] DependsOn { get; set; }
}

/// <summary>MCP tool: replace one project's solution-level dependencies (build order), with the
/// names and the absence of cycles checked before anything is written.</summary>
internal sealed class SetProjectDependenciesTool : McpTool<SetProjectDependenciesArgs>
{
    public override string Name => "solution_set_project_dependencies";
    public override string Description =>
        "Set a project's solution-level dependencies (Visual Studio's Project Dependencies " +
        "dialog): the projects that must build before it, without adding a project reference. " +
        "depends_on REPLACES the current list (empty clears it): to add or remove one and keep " +
        "the rest, solution_add_project_dependency / solution_remove_project_dependency. " +
        "Dependencies implied by a project " +
        "reference are never changed: naming one is skipped and said in reason. Checks every " +
        "name, self-dependency and cycles across the whole solution, implied edges included, " +
        "before changing anything; a refusal names the problem (the cycle as 'A -> B -> A') " +
        "and leaves the solution as it was. Saves the solution and returns the project's " +
        "resulting { name, depends_on, implied }.";

    // Replacing the list drops whatever the caller left out, and the solution file is saved.
    public override bool Destructive => true;
    public override bool Idempotent => true;

    protected override async Task<object> InvokeAsync(SetProjectDependenciesArgs args)
    {
        var r = await IdeContextService.Instance.SetProjectDependenciesAsync(args.ProjectName, args.DependsOn);
        return new
        {
            ok = r.Ok,
            project = r.Project is { } p ? new { name = p.Name, depends_on = p.DependsOn, implied = p.Implied } : null,
            reason = r.Reason,
        };
    }
}
