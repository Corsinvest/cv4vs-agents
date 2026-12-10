/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using System;
using System.Collections.Generic;
using System.Linq;

namespace Corsinvest.VisualStudio.Agents.Ide;

/// <summary>Cycle check over solution-level project dependencies, run before anything is written:
/// what the IDE does with a dependency that closes a cycle is not documented, and a refusal
/// naming the path is more use to the caller than whatever it does.</summary>
internal static class DependencyGraph
{
    /// <summary>The first cycle found, as a path that starts and ends on the same project
    /// (<c>["A", "B", "A"]</c>), or an empty list when there is none. Names compare
    /// OrdinalIgnoreCase. Keys and edges are walked sorted, so the same graph always reports the
    /// same path.</summary>
    public static IReadOnlyList<string> FindCycle(IReadOnlyDictionary<string, IReadOnlyCollection<string>> edges)
    {
        var cmp = StringComparer.OrdinalIgnoreCase;
        var adjacency = new Dictionary<string, List<string>>(cmp);
        foreach (var kv in edges)
        {
            if (!adjacency.TryGetValue(kv.Key, out var list)) { adjacency[kv.Key] = list = []; }
            if (kv.Value is not null) { list.AddRange(kv.Value); }
        }
        foreach (var list in adjacency.Values) { list.Sort(cmp); }

        // 1 = on the current path, 2 = fully explored and cycle-free.
        var state = new Dictionary<string, int>(cmp);
        var path = new List<string>();

        List<string> Visit(string node)
        {
            state[node] = 1;
            path.Add(node);
            if (adjacency.TryGetValue(node, out var next))
            {
                foreach (var n in next)
                {
                    state.TryGetValue(n, out var s);
                    if (s == 1)
                    {
                        var start = path.FindIndex(p => cmp.Equals(p, n));
                        return [.. path.Skip(start), path[start]];
                    }
                    if (s == 0 && Visit(n) is { Count: > 0 } found) { return found; }
                }
            }
            path.RemoveAt(path.Count - 1);
            state[node] = 2;
            return [];
        }

        foreach (var key in adjacency.Keys.OrderBy(k => k, cmp))
        {
            if (state.ContainsKey(key)) { continue; }
            if (Visit(key) is { Count: > 0 } cycle) { return cycle; }
        }
        return [];
    }
}
