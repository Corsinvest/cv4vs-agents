/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Ide;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Mcp.Tools;

/// <summary>MCP tool: read the startup projects, so they can be checked before debug_start and put
/// back after a change.</summary>
internal sealed class GetStartupProjectsTool : McpTool<NoArgs>
{
    public override string Name => "solution_get_startup_projects";
    public override string Description =>
        "Get the solution's startup projects, the ones debug_start (F5) and " +
        "debug_start_no_debugger (Ctrl+F5) launch, in launch order and under the names " +
        "solution_set_startup_projects and solution_set_startup_project take. One entry for a " +
        "single startup project, several for 'Multiple startup projects', empty when none is set. " +
        "Takes no arguments and changes nothing.";

    public override bool ReadOnly => true;
    public override bool Idempotent => true;

    protected override async Task<object> InvokeAsync(NoArgs args)
    {
        var r = await IdeContextService.Instance.GetConfigurationAsync();
        return new { ok = r.Ok, startup_projects = r.StartupProjects, reason = r.Reason };
    }
}
