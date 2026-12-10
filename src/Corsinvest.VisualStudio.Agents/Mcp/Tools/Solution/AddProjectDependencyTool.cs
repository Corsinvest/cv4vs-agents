/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Ide;
using Newtonsoft.Json;
using System.ComponentModel.DataAnnotations;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Mcp.Tools;

internal sealed class AddProjectDependencyArgs
{
    [Required, JsonProperty("project_name")]
    [Description("Project whose dependencies to change.")]
    public string ProjectName { get; set; }

    [Required, JsonProperty("depends_on")]
    [Description("The project it depends on.")]
    public string DependsOn { get; set; }
}

/// <summary>MCP tool: add one solution-level build dependency, keeping the others.</summary>
internal sealed class AddProjectDependencyTool : McpTool<AddProjectDependencyArgs>
{
    public override string Name => "solution_add_project_dependency";
    public override string Description =>
        "Add one solution-level dependency to a project (Visual Studio's Project Dependencies " +
        "dialog): depends_on must build before project_name, without a project reference. The " +
        "other dependencies are kept. Same checks as solution_set_project_dependencies (names, " +
        "self-dependency, cycles, nothing changed on refusal); one already there, or already " +
        "implied by a project reference, changes nothing and says so in reason. Saves the " +
        "solution and returns the project's resulting { name, depends_on, implied }.";

    public override bool Idempotent => true;

    protected override async Task<object> InvokeAsync(AddProjectDependencyArgs args)
    {
        var r = await IdeContextService.Instance.ChangeProjectDependencyAsync(args.ProjectName, args.DependsOn, add: true);
        return new
        {
            ok = r.Ok,
            project = r.Project is { } p ? new { name = p.Name, depends_on = p.DependsOn, implied = p.Implied } : null,
            reason = r.Reason,
        };
    }
}
