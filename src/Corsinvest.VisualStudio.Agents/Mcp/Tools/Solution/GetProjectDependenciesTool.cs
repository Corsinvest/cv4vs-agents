/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Ide;
using Newtonsoft.Json;
using System.Linq;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Mcp.Tools;

internal sealed class GetProjectDependenciesArgs
{
    [JsonProperty("project_name")]
    [Description("Project to read. Omit for every project in the solution.")]
    public string ProjectName { get; set; }
}

/// <summary>MCP tool: read the solution-level project dependencies (build order), the ones the
/// Project Dependencies dialog sets.</summary>
internal sealed class GetProjectDependenciesTool : McpTool<GetProjectDependenciesArgs>
{
    public override string Name => "solution_get_project_dependencies";
    public override string Description =>
        "Get the project dependencies that decide build order (Visual Studio's Project " +
        "Dependencies dialog). depends_on holds the ones set in the solution file, the only ones " +
        "solution_set_project_dependencies changes; implied holds the ones a project reference " +
        "brings, which only removing the reference takes away. Pass project_name for one " +
        "project, omit it for all. Returns projects as [{ name, depends_on, implied }], sorted " +
        "by name. Changes nothing.";

    public override bool ReadOnly => true;
    public override bool Idempotent => true;

    protected override async Task<object> InvokeAsync(GetProjectDependenciesArgs args)
    {
        var r = await IdeContextService.Instance.GetProjectDependenciesAsync(args.ProjectName);
        return new
        {
            ok = r.Ok,
            projects = r.Projects.Select(p => new { name = p.Name, depends_on = p.DependsOn, implied = p.Implied }).ToArray(),
            reason = r.Reason,
        };
    }
}
