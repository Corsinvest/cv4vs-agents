/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Ide;
using Newtonsoft.Json;
using System.ComponentModel.DataAnnotations;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Mcp.Tools;

internal sealed class SetStartupProjectsArgs
{
    [Required, JsonProperty("project_names")]
    [Description("Names of the projects to start, in launch order. At least one.")]
    public string[] ProjectNames { get; set; }
}

/// <summary>MCP tool: set several startup projects (Visual Studio's "Multiple startup projects"),
/// so debug_start launches a whole multi-project environment at once.</summary>
internal sealed class SetStartupProjectsTool : McpTool<SetStartupProjectsArgs>
{
    public override string Name => "solution_set_startup_projects";
    public override string Description =>
        "Set several startup projects at once (Visual Studio's 'Multiple startup projects'): " +
        "debug_start then launches all of them under the debugger, debug_start_no_debugger all of " +
        "them without it. Every project passed gets the 'Start' action; one left out does not " +
        "start. The per-project 'Start without debugging' action of the Solution Properties " +
        "dialog cannot be set from here. Every name is checked first: one unknown name changes " +
        "nothing and returns the available projects. Returns ok plus startup_projects as read back " +
        "from the IDE. For a single project, solution_set_startup_project.";

    public override bool Idempotent => true;

    protected override async Task<object> InvokeAsync(SetStartupProjectsArgs args)
    {
        var r = await IdeContextService.Instance.SetStartupProjectsAsync(args.ProjectNames);
        return new { ok = r.Ok, startup_projects = r.StartupProjects, reason = r.Reason };
    }
}
