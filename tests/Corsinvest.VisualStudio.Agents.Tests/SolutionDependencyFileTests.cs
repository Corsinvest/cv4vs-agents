/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using System.Linq;
using Corsinvest.VisualStudio.Agents.Ide;
using Xunit;

namespace Corsinvest.VisualStudio.Agents.Tests;

/// <summary>The solution file as the source of the explicit build dependencies, the ones
/// solution_set_project_dependencies may change.</summary>
public class SolutionDependencyFileTests
{
    private const string Dir = @"C:\sol";

    [Fact]
    public void Slnx_DependencyUnderNestedFolder_ResolvedToFullPaths()
    {
        const string slnx = """
            <Solution>
              <Project Path="src/Api/Api.csproj" />
              <Folder Name="/services/">
                <Project Path="src/Web/Web.csproj">
                  <BuildDependency Project="src/Api/Api.csproj" />
                  <BuildDependency Project="src\Worker\Worker.csproj" />
                </Project>
              </Folder>
            </Solution>
            """;
        var map = SolutionDependencyFile.ParseSlnx(slnx, Dir);

        Assert.Single(map);
        var deps = map[@"C:\SOL\src\Web\Web.csproj"];
        Assert.Equal(new[] { @"C:\sol\src\Api\Api.csproj", @"C:\sol\src\Worker\Worker.csproj" },
            deps.OrderBy(d => d).ToArray());
    }

    [Fact]
    public void Slnx_NoDependencies_Empty() =>
        Assert.Empty(SolutionDependencyFile.ParseSlnx("<Solution><Project Path=\"a/a.csproj\" /></Solution>", Dir));

    [Fact]
    public void Sln_ProjectDependenciesSection_ResolvedThroughGuids()
    {
        const string sln = """
            Microsoft Visual Studio Solution File, Format Version 12.00
            Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "src\Api\Api.csproj", "{11111111-1111-1111-1111-111111111111}"
            EndProject
            Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Web", "src\Web\Web.csproj", "{22222222-2222-2222-2222-222222222222}"
            	ProjectSection(ProjectDependencies) = postProject
            		{11111111-1111-1111-1111-111111111111} = {11111111-1111-1111-1111-111111111111}
            	EndProjectSection
            EndProject
            Project("{2150E333-8FDC-42A3-9474-1A3956D46DE8}") = "folder", "folder", "{33333333-3333-3333-3333-333333333333}"
            	ProjectSection(SolutionItems) = preProject
            		README.md = README.md
            	EndProjectSection
            EndProject
            """;
        var map = SolutionDependencyFile.ParseSln(sln.Replace("\n", "\r\n"), Dir);

        Assert.Single(map);
        Assert.Equal(new[] { @"C:\sol\src\Api\Api.csproj" }, map[@"C:\sol\src\Web\Web.csproj"].ToArray());
    }

    [Fact]
    public void Read_MissingFile_Empty() =>
        Assert.Empty(SolutionDependencyFile.Read(@"C:\does\not\exist.slnx"));
}
