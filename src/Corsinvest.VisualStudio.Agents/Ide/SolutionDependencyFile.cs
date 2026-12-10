/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using System.Xml.Linq;

namespace Corsinvest.VisualStudio.Agents.Ide;

/// <summary><para>
/// The solution-level build dependencies as written in the solution file: <c>&lt;BuildDependency&gt;</c>
/// in a <c>.slnx</c>, <c>ProjectSection(ProjectDependencies)</c> in a <c>.sln</c>.
/// </para>
/// <para>
/// The file is the only place that tells them apart from the ones a project reference implies:
/// <c>BuildDependency.RequiredProjects</c> lists both, and <c>RemoveAllProjects</c> drops an implied
/// one from the IDE's view without touching the reference (seen in the Exp instance), so a tool
/// working from DTE alone reports a removal that the next reload undoes.
/// </para></summary>
internal static class SolutionDependencyFile
{
    /// <summary>Project file full path to the full paths it depends on, both OrdinalIgnoreCase.
    /// Empty when the file is missing or cannot be read: the caller then sees every dependency as
    /// implied, which errs on the side of not touching it.</summary>
    public static Dictionary<string, HashSet<string>> Read(string solutionPath)
    {
        try
        {
            if (string.IsNullOrEmpty(solutionPath) || !File.Exists(solutionPath)) { return Empty(); }
            var dir = Path.GetDirectoryName(solutionPath);
            var text = File.ReadAllText(solutionPath);
            return string.Equals(Path.GetExtension(solutionPath), ".slnx", StringComparison.OrdinalIgnoreCase)
                ? ParseSlnx(text, dir)
                : ParseSln(text, dir);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.Warn($"[ide] could not read the dependencies in '{solutionPath}': {ex.Message}");
            return Empty();
        }
    }

    /// <summary>A <c>.slnx</c>: <c>&lt;Project Path="…"&gt;&lt;BuildDependency Project="…" /&gt;</c>, at
    /// any folder depth.</summary>
    public static Dictionary<string, HashSet<string>> ParseSlnx(string text, string solutionDir)
    {
        var result = Empty();
        foreach (var p in XDocument.Parse(text).Descendants("Project"))
        {
            var path = (string)p.Attribute("Path");
            if (string.IsNullOrEmpty(path)) { continue; }
            foreach (var d in p.Elements("BuildDependency"))
            {
                var dep = (string)d.Attribute("Project");
                if (!string.IsNullOrEmpty(dep)) { Add(result, Full(solutionDir, path), Full(solutionDir, dep)); }
            }
        }
        return result;
    }

    private static readonly Regex SlnProject = new(
        @"^Project\(""\{[^}]+\}""\)\s*=\s*""[^""]*""\s*,\s*""(?<path>[^""]*)""\s*,\s*""(?<guid>\{[^}]+\})""",
        RegexOptions.Multiline | RegexOptions.CultureInvariant);

    private static readonly Regex SlnDependency = new(
        @"^\s*(?<guid>\{[^}]+\})\s*=\s*\{[^}]+\}\s*$",
        RegexOptions.CultureInvariant);

    /// <summary>A <c>.sln</c>: each project's <c>ProjectSection(ProjectDependencies)</c> lists
    /// GUIDs, resolved to paths through the <c>Project(…)</c> lines.</summary>
    public static Dictionary<string, HashSet<string>> ParseSln(string text, string solutionDir)
    {
        var result = Empty();
        var pathOf = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (Match m in SlnProject.Matches(text)) { pathOf[m.Groups["guid"].Value] = m.Groups["path"].Value; }

        string current = null;
        var inSection = false;
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.TrimEnd('\r');
            var trimmed = line.Trim();
            if (SlnProject.Match(line) is { Success: true } pm) { current = pm.Groups["path"].Value; continue; }
            if (trimmed.StartsWith("ProjectSection(ProjectDependencies)", StringComparison.OrdinalIgnoreCase)) { inSection = true; continue; }
            if (trimmed.StartsWith("EndProjectSection", StringComparison.OrdinalIgnoreCase)) { inSection = false; continue; }
            if (trimmed.StartsWith("EndProject", StringComparison.OrdinalIgnoreCase)) { current = null; continue; }
            if (!inSection || current is null) { continue; }
            if (SlnDependency.Match(line) is { Success: true } dm && pathOf.TryGetValue(dm.Groups["guid"].Value, out var depPath))
            {
                Add(result, Full(solutionDir, current), Full(solutionDir, depPath));
            }
        }
        return result;
    }

    private static Dictionary<string, HashSet<string>> Empty() => new(StringComparer.OrdinalIgnoreCase);

    private static void Add(Dictionary<string, HashSet<string>> map, string project, string dependency)
    {
        if (!map.TryGetValue(project, out var set)) { map[project] = set = new HashSet<string>(StringComparer.OrdinalIgnoreCase); }
        set.Add(dependency);
    }

    /// <summary>A path from the solution file, made absolute. Both formats may use either slash.</summary>
    private static string Full(string solutionDir, string relative) =>
        Path.GetFullPath(Path.Combine(solutionDir ?? "", relative.Replace('/', Path.DirectorySeparatorChar)));
}
