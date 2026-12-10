/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using System.Collections.Generic;
using Corsinvest.VisualStudio.Agents.Ide;
using Xunit;

namespace Corsinvest.VisualStudio.Agents.Tests;

/// <summary>The cycle check solution_set_project_dependencies runs before writing anything.</summary>
public class DependencyGraphTests
{
    private static IReadOnlyDictionary<string, IReadOnlyCollection<string>> Graph(params (string From, string[] To)[] edges)
    {
        var d = new Dictionary<string, IReadOnlyCollection<string>>();
        foreach (var (from, to) in edges) { d[from] = to; }
        return d;
    }

    [Fact]
    public void NoEdges_NoCycle() => Assert.Empty(DependencyGraph.FindCycle(Graph()));

    [Fact]
    public void Chain_NoCycle() =>
        Assert.Empty(DependencyGraph.FindCycle(Graph(("A", new[] { "B" }), ("B", new[] { "C" }), ("C", new string[0]))));

    [Fact]
    public void Diamond_NoCycle() =>
        Assert.Empty(DependencyGraph.FindCycle(Graph(("A", new[] { "B", "C" }), ("B", new[] { "D" }), ("C", new[] { "D" }))));

    [Fact]
    public void SelfLoop_IsCycle() =>
        Assert.Equal(new[] { "A", "A" }, DependencyGraph.FindCycle(Graph(("A", new[] { "A" }))));

    [Fact]
    public void TwoNodeCycle_ReportsPath() =>
        Assert.Equal(new[] { "A", "B", "A" }, DependencyGraph.FindCycle(Graph(("A", new[] { "B" }), ("B", new[] { "A" }))));

    [Fact]
    public void CycleReachedOnlyFromLaterKey_IsFound() =>
        Assert.Equal(new[] { "B", "C", "B" }, DependencyGraph.FindCycle(Graph(("A", new string[0]), ("B", new[] { "C" }), ("C", new[] { "B" }))));

    [Fact]
    public void CycleNotStartingAtRoot_PathStartsAtCycle() =>
        Assert.Equal(new[] { "B", "C", "B" }, DependencyGraph.FindCycle(Graph(("A", new[] { "B" }), ("B", new[] { "C" }), ("C", new[] { "B" }))));

    [Fact]
    public void NamesCompareIgnoringCase() =>
        Assert.Equal(new[] { "A", "b", "A" }, DependencyGraph.FindCycle(Graph(("A", new[] { "b" }), ("B", new[] { "a" }))));

    [Fact]
    public void NodeOnlyOnRightSide_NoCycle() =>
        Assert.Empty(DependencyGraph.FindCycle(Graph(("A", new[] { "X" }), ("B", new[] { "X" }))));
}
