/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Core.Changes;
using EnvDTE;
using EnvDTE80;
using Microsoft.VisualStudio;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Shell.Interop;
using Microsoft.VisualStudio.Text;
using Microsoft.VisualStudio.TextManager.Interop;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Ide;

/// <summary>
/// IdeContextService, IDE query/action side: the operations the MCP tools call
/// (identity, build, project structure, workspace folders, open editors,
/// diagnostics, open file / diff, format / organize, interactive exec). The
/// live context tracking (active view + selection + emit) lives in
/// IdeContextService.cs.
/// </summary>
internal sealed partial class IdeContextService
{
    //  IDE identity (lock file + UI hints)

    /// <summary>DTE version's major → the VS marketing year (null when unknown).
    /// Single source for both the lock-file ideName and the MCP version/edition tools.</summary>
    private static string MarketingYear(string version)
        => (version?.Split('.').FirstOrDefault()) switch
        {
            "17" => "2022",
            "18" => "2026",
            _ => null,
        };

    /// <summary>Friendly name of the running IDE for the lock file's
    /// <c>ideName</c> field. Maps DTE's numeric version to the marketing
    /// name when known: users see "Visual Studio 2026" instead of
    /// "Visual Studio 18.0".</summary>
    public async Task<string> GetIdeNameAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var version = (Package.GetGlobalService(typeof(DTE)) as DTE)?.Version;
        if (string.IsNullOrEmpty(version)) { return "Visual Studio"; }
        return $"Visual Studio {MarketingYear(version) ?? version}";
    }

    /// <summary>Visual Studio version details for the MCP version/edition tools:
    /// marketing name ("Visual Studio 2026"), marketing year ("2026"), raw DTE
    /// version ("18.0"), and edition ("Enterprise"/"Professional"/"Community").</summary>
    public async Task<(string Name, string Year, string Version, string Edition)> GetIdeInfoAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var version = dte?.Version ?? "";
        var edition = dte?.Edition ?? "";
        var year = MarketingYear(version);
        var name = year == null
            ? (string.IsNullOrEmpty(version) ? "Visual Studio" : $"Visual Studio {version}")
            : $"Visual Studio {year}";
        return (name, year ?? "", version, edition);
    }

    //  Build (MCP buildSolution / buildProject)

    /// <summary><para>
    /// Wait for a build/clean kicked with WaitFor…=false, yielding the UI thread between
    /// polls.
    /// </para>
    /// <para>
    /// The blocking overloads (WaitForBuildToFinish: true) are a synchronous COM call that never
    /// pumps: called from the UI thread (which every DTE access has to be) they freeze the whole
    /// IDE for the length of the build. Ctrl+Shift+B doesn't, which is what gives it away as a
    /// defect rather than a constraint. The tool still can't return until the build ends (it owes
    /// the caller LastBuildInfo plus the Error List); what changes is that the user no longer waits
    /// with it.
    /// </para>
    /// <para>
    /// The await is what does the work: leaving the UI thread lets VS pump again, and
    /// SwitchToMainThreadAsync takes it back for the next read of BuildState, which is itself a DTE
    /// call. 200ms is short enough to not add a visible tail to a fast build and long enough to cost
    /// nothing on a long one.
    /// </para>
    /// <para>
    /// Returns false if BuildState never left vsBuildStateInProgress within the cap. Without one a
    /// wedged build (MSBuild zombie, a target that never closes) leaves the MCP call pending
    /// forever, and the caller has no way to tell that from a build that is merely slow.
    /// </para></summary>
    private static async Task<bool> WaitForBuildAsync(SolutionBuild sb)
    {
        // Poll at least once before testing: BuildState can still read vsBuildStateDone on the first
        // look after kicking off, and exiting here would report the PREVIOUS build's LastBuildInfo
        // as this one's result.
        for (var i = 0; i < BuildPollMaxTries; i++)
        {
            await Task.Delay(BuildPollMs);
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (sb.BuildState != vsBuildState.vsBuildStateInProgress) { return true; }
        }
        return false;
    }

    private const int BuildPollMs = 200;
    // 30 minutes: past any real build, short enough that a wedged one still answers.
    private const int BuildPollMaxTries = 30 * 60 * 1000 / BuildPollMs;
    // 15 seconds: a cancel stops at the first target boundary, so it either lands quickly or the
    // build is wedged: waiting the full build cap would only delay saying so.
    private const int CancelPollMaxTries = 15 * 1000 / BuildPollMs;

    private static string BuildTimedOutMessage(string verb) =>
        $"{verb} still in progress after {BuildPollMaxTries * BuildPollMs / 60000} minutes: " +
        "check the Output window; the IDE was left building; build_cancel stops it.";

    /// <summary>Build the whole solution (projectName null) or a single project, then report success
    /// plus the Error List down to <paramref name="severity"/>. Kicks the build without waiting and
    /// polls SolutionBuild.BuildState, so the IDE stays live while it runs; see
    /// <see cref="WaitForBuildAsync"/>.</summary>
    public async Task<BuildResult> BuildAsync(string projectName, string severity)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb == null)
        {
            return new BuildResult { Ok = false, Message = "No solution open." };
        }
        try
        {
            if (string.IsNullOrEmpty(projectName))
            {
                sb.Build(WaitForBuildToFinish: false);
            }
            else
            {
                // BuildProject needs the active solution-configuration name and the
                // project's unique name; match by file name or unique name.
                var config = sb.ActiveConfiguration?.Name;
                var proj = FindProjectDeep(dte, projectName, out var available);
                if (proj == null)
                {
                    return new BuildResult
                    {
                        Ok = false,
                        Message = $"Project not found: {projectName}. Available: {string.Join(", ", available)}",
                    };
                }
                sb.BuildProject(config, proj.UniqueName, WaitForBuildToFinish: false);
            }

            if (!await WaitForBuildAsync(sb))
            {
                return new BuildResult { Ok = false, Message = BuildTimedOutMessage("Build") };
            }

            // LastBuildInfo = number of projects that FAILED (0 = success).
            var failed = sb.LastBuildInfo;
            // MSBuild updates the Error List after the build state has already gone back to done,
            // in both directions: a failed build read straight away came back with an empty list,
            // and a successful one came back still holding the previous build's errors, measured
            // surviving three green builds in a row, so "it clears itself next time" is not
            // something to rely on. Waiting for the list to agree with LastBuildInfo covers both.
            await WaitForErrorListAsync(dte, expectErrors: failed > 0);
            var (errors, skipped) = await CollectBuildErrorsAsync(dte, severity);
            var message = failed == 0 ? "Build succeeded." : $"Build failed: {failed} project(s).";
            // What was filtered out gets a line of its own. Without it a green build reads as
            // "errors: [], nothing to see", when there may be a hundred warnings behind it and no
            // hint that asking would show them.
            if (skipped > 0)
            {
                message += $" {skipped} more item(s) at a lower severity: pass severity:'warning' or 'all' to list them.";
            }
            return new BuildResult
            {
                Ok = failed == 0,
                FailedProjects = failed,
                Errors = errors,
                Message = message,
                Configuration = ActiveConfigurationName(sb),
            };
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.BuildAsync", ex);
            return new BuildResult { Ok = false, Message = $"Build error: {ex.Message}" };
        }
    }

    /// <summary>Clean the solution (delete bin/obj outputs) and wait for it, polling like
    /// <see cref="BuildAsync"/> so the IDE stays live. No error collection: unlike a build, a clean
    /// produces no diagnostics: <c>LastBuildInfo</c> is the only outcome there is.</summary>
    public async Task<BuildResult> CleanAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb == null)
        {
            return new BuildResult { Ok = false, Message = "No solution open." };
        }
        try
        {
            sb.Clean(WaitForCleanToFinish: false);
            if (!await WaitForBuildAsync(sb))
            {
                return new BuildResult { Ok = false, Message = BuildTimedOutMessage("Clean") };
            }
            var failed = sb.LastBuildInfo;
            return new BuildResult
            {
                Ok = failed == 0,
                FailedProjects = failed,
                Message = failed == 0 ? "Clean succeeded." : $"Clean failed: {failed} project(s).",
            };
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.CleanAsync", ex);
            return new BuildResult { Ok = false, Message = $"Clean error: {ex.Message}" };
        }
    }

    /// <summary><para>Ask the running build to stop and wait for it to actually stop.</para>
    /// <para>
    /// The cancel goes through <c>IVsSolutionBuildManager</c>: <c>EnvDTE.SolutionBuild</c> can start,
    /// clean and query a build but has no way to stop one: there is no <c>Cancel</c> anywhere in
    /// EnvDTE, not on <c>SolutionBuild2</c> either. State is still read from <c>SolutionBuild</c>,
    /// which is what the rest of this file polls.
    /// </para>
    /// <para>
    /// Cancelling only requests the stop: MSBuild finishes the targets already in flight before the
    /// state leaves <c>vsBuildStateInProgress</c>, so returning right after the call would report a
    /// stop that hasn't happened. Polling here is what lets the caller learn whether the IDE is free
    /// again; otherwise the next build stacks on top of one still running.
    /// </para>
    /// <para>
    /// The wait is capped far below <see cref="BuildPollMaxTries"/>: a cancel that hasn't taken
    /// within seconds is a wedged build, and reporting that is more useful than blocking on it.
    /// </para></summary>
    public async Task<BuildResult> CancelBuildAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb == null)
        {
            return new BuildResult { Ok = false, Message = "No solution open." };
        }
        try
        {
            // Not an error: the caller asked for a stop and there is nothing running, which is the
            // state they wanted. Saying so plainly stops the model from retrying.
            if (sb.BuildState != vsBuildState.vsBuildStateInProgress)
            {
                return new BuildResult { Ok = true, Message = "No build is running." };
            }
            if (Package.GetGlobalService(typeof(SVsSolutionBuildManager)) is not IVsSolutionBuildManager bm)
            {
                return new BuildResult { Ok = false, Message = "Build manager not available." };
            }
            var hr = bm.CanCancelUpdateSolutionConfiguration(out var canCancel);
            if (ErrorHandler.Succeeded(hr) && canCancel == 0)
            {
                return new BuildResult
                {
                    Ok = false,
                    Message = "This build cannot be cancelled: check the Output window; the IDE was left building.",
                };
            }
            ErrorHandler.ThrowOnFailure(bm.CancelUpdateSolutionConfiguration());
            for (var i = 0; i < CancelPollMaxTries; i++)
            {
                await Task.Delay(BuildPollMs);
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (sb.BuildState != vsBuildState.vsBuildStateInProgress)
                {
                    // LastBuildInfo counts projects that did not build. After a cancel that count is
                    // whatever the build had reached, not a verdict on the code, so it is reported
                    // for information and never turned into Ok=false.
                    return new BuildResult
                    {
                        Ok = true,
                        FailedProjects = sb.LastBuildInfo,
                        Message = "Build cancelled.",
                    };
                }
            }
            return new BuildResult
            {
                Ok = false,
                Message = $"Cancel requested but the build was still running {CancelPollMaxTries * BuildPollMs / 1000}s later: " +
                          "check the Output window; the IDE was left building.",
            };
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.CancelBuildAsync", ex);
            return new BuildResult { Ok = false, Message = $"Cancel error: {ex.Message}" };
        }
    }

    /// <summary>Wait for the Error List to catch up with the build that just ended, or give up
    /// quietly. <paramref name="expectErrors"/> says which way: a failed build waits for errors to
    /// appear, a successful one for the previous build's to go.
    /// <para>The build being over is not the same as the list having been updated: MSBuild does
    /// that after <c>BuildState</c> is already back to done, in both directions. Reading
    /// immediately gave a failed build an empty list, whose errors then showed up in the NEXT
    /// build's result; and gave a green build the errors of the one before it, measured surviving
    /// three green builds in a row.</para>
    /// <para>Giving up after the cap leaves the old behaviour rather than holding the caller: a
    /// list that disagrees with the build is wrong, but so is a tool that never answers. A failure
    /// with genuinely nothing to report (a project that would not load) pays the full cap, which
    /// is why it is seconds rather than longer.</para></summary>
    private static async Task WaitForErrorListAsync(DTE dte, bool expectErrors)
    {
        for (var i = 0; i < ErrorListPollMaxTries; i++)
        {
            // Errors only, whatever severity the caller asked for: a green build legitimately
            // leaves warnings behind, and counting those as "not settled yet" would make every
            // successful build with a warning in it pay the full cap for nothing.
            var (items, _) = await CollectBuildErrorsAsync(dte, "error");
            if (items.Count > 0 == expectErrors) { return; }
            await Task.Delay(ErrorListPollMs);
        }
    }

    private const int ErrorListPollMs = 100;
    // 3 seconds: the list settles well under one on a real build, and neither direction may hold
    // the tool longer than that when it never settles at all.
    private const int ErrorListPollMaxTries = 3000 / ErrorListPollMs;

    /// <summary>Read the Error List after a build, down to <paramref name="severity"/>: "error"
    /// (the default), "warning", or "all": each level meaning that one and everything worse, the
    /// way a log level does. Reports how many were left out, so a caller taking the default still
    /// learns there is more to ask for.</summary>
    private static async Task<(List<BuildError> items, int skipped)> CollectBuildErrorsAsync(DTE dte, string severity)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var list = new List<BuildError>();
        var skipped = 0;
        var items = (dte as DTE2)?.ToolWindows?.ErrorList?.ErrorItems;
        if (items == null) { return (list, 0); }

        // EnvDTE orders these the other way round: High(4) is an error, Low(2) an info, so the
        // floor is a minimum level, not a maximum.
        var floor = severity switch
        {
            "all" => vsBuildErrorLevel.vsBuildErrorLevelLow,
            "warning" => vsBuildErrorLevel.vsBuildErrorLevelMedium,
            _ => vsBuildErrorLevel.vsBuildErrorLevelHigh,
        };

        for (int i = 1; i <= items.Count; i++)
        {
            try
            {
                var it = items.Item(i);
                if (it.ErrorLevel < floor) { skipped++; continue; }
                list.Add(new BuildError
                {
                    File = it.FileName,
                    Line = it.Line,
                    Description = it.Description,
                    Project = it.Project,
                    Severity = SeverityToLsp(it.ErrorLevel),
                });
            }
            catch { /* skip malformed item */ }
        }
        return (list, skipped);
    }

    /// <summary>Set the solution's startup project (the one F5/debug_start launches).
    /// Resolves the friendly name to the DTE UniqueName; lists available projects on mismatch.</summary>
    public async Task<(bool Ok, string StartupProject, string Reason)> SetStartupProjectAsync(string projectName)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        if (dte?.Solution == null) { return (false, null, "No solution open."); }
        var names = new List<string>();
        Project match = null;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Project p in dte.Solution.Projects)
        {
            // Recurse into solution folders so nested projects are reachable.
            CollectStartupCandidate(p, projectName, names, seen, 0, ref match);
        }
        if (match == null)
        {
            names.Sort(StringComparer.OrdinalIgnoreCase);
            return (false, null, "Project not found. Available: " + string.Join(", ", names));
        }
        dte.Solution.SolutionBuild.StartupProjects = match.UniqueName;
        return (true, match.Name, null);
    }

    /// <summary><para>
    /// Set several startup projects: the native "Multiple startup projects" setting, so F5 and
    /// Ctrl+F5 launch all of them. Every name is resolved before anything is written; one unknown
    /// name fails the call and leaves the setting as it was.
    /// </para>
    /// <para>
    /// Every project passed gets the "Start" action. DTE has no API for the per-project action of
    /// Solution Properties: a project in the array starts, one outside it does not.
    /// </para></summary>
    public async Task<(bool Ok, string[] StartupProjects, string Reason)> SetStartupProjectsAsync(IReadOnlyList<string> projectNames)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb is null) { return (false, [], "No solution open."); }
        if (projectNames is not { Count: > 0 }) { return (false, StartupProjectNames(dte, sb), "Pass at least one project name."); }

        var unique = new List<string>();
        foreach (var name in projectNames)
        {
            var proj = FindProjectDeep(dte, name, out var available);
            if (proj is null)
            {
                return (false, StartupProjectNames(dte, sb), $"Project not found: {name}. Available: {string.Join(", ", available)}");
            }
            // Order kept: it is the launch order.
            if (!unique.Contains(proj.UniqueName, StringComparer.OrdinalIgnoreCase)) { unique.Add(proj.UniqueName); }
        }

        try
        {
            sb.StartupProjects = unique.Cast<object>().ToArray();
            return (true, StartupProjectNames(dte, sb), null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.SetStartupProjectsAsync", ex);
            return (false, StartupProjectNames(dte, sb), $"Could not set the startup projects: {ex.Message}");
        }
    }

    /// <summary><para>
    /// Switch the active solution configuration (Debug, Release, …), the one an
    /// argument-less build compiles. Accepts either the bare name ("Release") or the name with its
    /// platform ("Release|Any CPU"); the bare form matches the first platform offered for it.
    /// </para>
    /// <para>
    /// This changes the IDE for the user, not just for the call: the toolbar dropdown moves and
    /// stays moved, and their next manual build follows it. That is why it is a tool of its own
    /// rather than an argument on build_solution: a build that quietly flipped the configuration
    /// and left it there would be a side effect nobody asked for.
    /// </para></summary>
    public async Task<(bool Ok, string Configuration, string Reason)> SetConfigurationAsync(string configuration)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb == null) { return (false, null, "No solution open."); }

        try
        {
            var names = CollectConfigurations(sb, configuration, out var match);
            if (match == null)
            {
                return (false, null, "Configuration not found. Available: " + string.Join(", ", names));
            }

            match.Activate();
            return (true, ActiveConfigurationName(sb), null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.SetConfigurationAsync", ex);
            return (false, null, $"Could not switch configuration: {ex.Message}");
        }
    }

    /// <summary>Report the active solution configuration and the ones that can be asked for.
    /// Reading this through a build would mean compiling the solution to learn a setting, and
    /// finding out what exists at all would mean sending a wrong name and reading the error.</summary>
    public async Task<(bool Ok, string Configuration, string[] Available, string StartupProject, string[] StartupProjects, string Reason)> GetConfigurationAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb == null) { return (false, null, [], null, [], "No solution open."); }

        try
        {
            var names = CollectConfigurations(sb, null, out _);
            var startup = StartupProjectNames(dte, sb);
            return (true, ActiveConfigurationName(sb), [.. names], startup.Length == 1 ? startup[0] : null, startup, null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.GetConfigurationAsync", ex);
            return (false, null, [], null, [], $"Could not read the configuration: {ex.Message}");
        }
    }

    /// <summary>The startup projects' display names, in the order VS holds them (the launch order,
    /// so not re-sorted). Empty when none is set or the IDE won't say.
    /// <para>StartupProjects holds UNIQUE names ("src\App\App.csproj"), while the name every
    /// other tool takes and reports is the display one ("App"). Translating here keeps the pair
    /// symmetric: what this returns is what solution_set_startup_project(s) accepts.</para></summary>
    private static string[] StartupProjectNames(DTE dte, SolutionBuild sb)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try
        {
            if (sb.StartupProjects is not Array arr) { return []; }
            var names = new List<string>();
            foreach (var item in arr)
            {
                if (item is not string unique || string.IsNullOrEmpty(unique)) { continue; }
                // Known by the build but not found in the tree: better the unique name than nothing.
                names.Add(DisplayNameOf(dte, unique) ?? unique);
            }
            return [.. names];
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.Warn($"[ide] could not read the startup projects: {ex.Message}");
            return [];
        }
    }

    /// <summary>The display name of the project with this UniqueName, or null when the tree has
    /// none. Must be called on the UI thread.</summary>
    private static string DisplayNameOf(DTE dte, string unique)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        foreach (Project p in dte.Solution.Projects)
        {
            if (FindByUniqueName(p, unique) is { } found) { return found.Name; }
        }
        return null;
    }

    /// <summary>Depth-first match on UniqueName, descending solution folders: a project nested in
    /// one is not in Solution.Projects at the top level.</summary>
    private static Project FindByUniqueName(Project project, string unique)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (string.Equals(project.UniqueName, unique, StringComparison.OrdinalIgnoreCase)) { return project; }
        if (project.ProjectItems == null) { return null; }
        foreach (ProjectItem item in project.ProjectItems)
        {
            if (item.SubProject == null) { continue; }
            var found = FindByUniqueName(item.SubProject, unique);
            if (found != null) { return found; }
        }
        return null;
    }

    /// <summary><para>
    /// The solution's configurations as sorted "name|platform" strings, and, when
    /// <paramref name="wanted"/> is given, the one matching it, by full form or by bare name.
    /// </para>
    /// <para>
    /// The set is not a tidying-up: SolutionConfigurations repeats a configuration once per
    /// project that defines it, so a three-project solution offers "Debug|Any CPU" three times.
    /// Must be called on the UI thread.
    /// </para></summary>
    private static SortedSet<string> CollectConfigurations(SolutionBuild sb, string wanted, out SolutionConfiguration match)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var names = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
        match = null;
        foreach (SolutionConfiguration c in sb.SolutionConfigurations)
        {
            // A configuration is (name, platform); SolutionContexts carries the platform, so the
            // display form is built here rather than read off a single property.
            var platform = PlatformOf(c);
            var full = string.IsNullOrEmpty(platform) ? c.Name : $"{c.Name}|{platform}";
            names.Add(full);
            if (match == null && !string.IsNullOrEmpty(wanted)
                && (string.Equals(full, wanted, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(c.Name, wanted, StringComparison.OrdinalIgnoreCase)))
            {
                match = c;
            }
        }
        return names;
    }

    /// <summary>One project's build dependencies, by display name: <c>DependsOn</c> the ones set in
    /// the solution, <c>Implied</c> the ones a project reference brings.</summary>
    internal sealed record ProjectDependencies(string Name, string[] DependsOn, string[] Implied);

    /// <summary><para>
    /// The build dependencies of one project, or of every project when
    /// <paramref name="projectName"/> is null, sorted by name, lists too.
    /// </para>
    /// <para>
    /// <c>RequiredProjects</c> lists both kinds, so the split comes from the solution file: what is
    /// written there is explicit, the rest is implied. A change made in the dialog and not saved yet
    /// therefore reads as implied until the solution is saved.
    /// </para></summary>
    public async Task<(bool Ok, ProjectDependencies[] Projects, string Reason)> GetProjectDependenciesAsync(string projectName)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb is null) { return (false, [], "No solution open."); }

        try
        {
            var fromFile = SolutionDependencyFile.Read(dte.Solution.FullName);
            if (string.IsNullOrEmpty(projectName))
            {
                var all = new List<ProjectDependencies>();
                foreach (var p in AllProjects(dte))
                {
                    try
                    {
                        all.Add(ToResult(p.Name, SplitDependencies(sb, p, fromFile)));
                    }
                    catch (Exception ex)
                    {
                        OutputWindowLogger.Global.Warn($"[ide] no build dependencies for '{p.Name}', left out: {ex.Message}");
                    }
                }
                return (true, [.. all.OrderBy(d => d.Name, StringComparer.OrdinalIgnoreCase)], null);
            }

            var proj = FindProjectDeep(dte, projectName, out var available);
            return proj is null
                ? (false, [], $"Project not found: {projectName}. Available: {string.Join(", ", available)}")
                : (true, [ToResult(proj.Name, SplitDependencies(sb, proj, fromFile))], null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.GetProjectDependenciesAsync", ex);
            return (false, [], $"Could not read the project dependencies: {ex.Message}");
        }
    }

    /// <summary><para>
    /// Replace one project's explicit build dependencies with <paramref name="dependsOn"/> (empty
    /// clears them), then save the solution: the setting lives in the solution file.
    /// </para>
    /// <para>
    /// The implied ones are left alone: removing one through DTE only hides it until the solution
    /// is reloaded (seen in the Exp instance), since the project reference that brings it is still
    /// there. One asked for that is already implied is skipped and named in the reason.
    /// </para>
    /// <para>
    /// Everything is checked before anything is written: every name resolves, the project does not
    /// depend on itself, and the whole graph, implied edges included, has no cycle. A refusal
    /// leaves the solution as it was.
    /// </para></summary>
    public async Task<(bool Ok, ProjectDependencies Project, string Reason)> SetProjectDependenciesAsync(string projectName, IReadOnlyList<string> dependsOn)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb is null) { return (false, null, "No solution open."); }

        var proj = FindProjectDeep(dte, projectName, out var available);
        if (proj is null)
        {
            return (false, null, $"Project not found: {projectName}. Available: {string.Join(", ", available)}");
        }

        try
        {
            var split = SplitDependencies(sb, proj, SolutionDependencyFile.Read(dte.Solution.FullName));
            var current = ToResult(proj.Name, split);
            var wanted = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var alreadyImplied = new List<string>();
            foreach (var name in dependsOn ?? [])
            {
                var dep = FindProjectDeep(dte, name, out _);
                if (dep is null)
                {
                    return (false, current, $"Project not found: {name}. Available: {string.Join(", ", available)}");
                }
                if (string.Equals(dep.UniqueName, proj.UniqueName, StringComparison.OrdinalIgnoreCase))
                {
                    return (false, current, $"A project cannot depend on itself: {proj.Name}.");
                }
                if (split.Implied.ContainsKey(dep.UniqueName)) { alreadyImplied.Add(dep.Name); continue; }
                wanted[dep.UniqueName] = dep.Name;
            }

            // The graph by UniqueName (display names can repeat across folders), every edge counted
            // whatever brings it, with this project's explicit edges swapped for the new list.
            var edges = new Dictionary<string, IReadOnlyCollection<string>>(StringComparer.OrdinalIgnoreCase);
            var display = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var p in AllProjects(dte))
            {
                try
                {
                    display[p.UniqueName] = p.Name;
                    edges[p.UniqueName] = [.. RequiredOf(sb.BuildDependencies.Item(p.UniqueName)).Keys];
                }
                catch (Exception ex)
                {
                    OutputWindowLogger.Global.Warn($"[ide] no build dependencies for '{p.Name}', left out of the cycle check: {ex.Message}");
                }
            }
            foreach (var kv in wanted) { display[kv.Key] = kv.Value; }
            edges[proj.UniqueName] = [.. split.Implied.Keys, .. wanted.Keys];
            var cycle = DependencyGraph.FindCycle(edges);
            if (cycle.Count > 0)
            {
                var path = string.Join(" -> ", cycle.Select(u => display.TryGetValue(u, out var n) ? n : u));
                return (false, current, $"That would create a cycle: {path}. Nothing was changed.");
            }

            var bd = sb.BuildDependencies.Item(proj.UniqueName);
            foreach (var unique in split.Explicit.Keys.Where(u => !wanted.ContainsKey(u)).ToList()) { bd.RemoveProject(unique); }
            foreach (var unique in wanted.Keys.Where(u => !split.Explicit.ContainsKey(u)).ToList()) { bd.AddProject(unique); }
            dte.Solution.SaveAs(dte.Solution.FullName);

            var after = ToResult(proj.Name, SplitDependencies(sb, proj, SolutionDependencyFile.Read(dte.Solution.FullName)));
            var note = alreadyImplied.Count > 0
                ? $"Already implied by a project reference, left as is: {string.Join(", ", alreadyImplied)}."
                : null;
            return (true, after, note);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.SetProjectDependenciesAsync", ex);
            return (false, null, $"Could not set the project dependencies: {ex.Message}");
        }
    }

    /// <summary>Add or remove one explicit build dependency, keeping the others: the current list
    /// with one entry changed, handed to <see cref="SetProjectDependenciesAsync"/> so the checks
    /// and the save are the same. Passed by UniqueName, which the lookup accepts, so two projects
    /// sharing a display name cannot be confused.</summary>
    public async Task<(bool Ok, ProjectDependencies Project, string Reason)> ChangeProjectDependencyAsync(string projectName, string dependencyName, bool add)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var sb = dte?.Solution?.SolutionBuild;
        if (sb is null) { return (false, null, "No solution open."); }

        var proj = FindProjectDeep(dte, projectName, out var available);
        if (proj is null)
        {
            return (false, null, $"Project not found: {projectName}. Available: {string.Join(", ", available)}");
        }

        List<string> next;
        try
        {
            var split = SplitDependencies(sb, proj, SolutionDependencyFile.Read(dte.Solution.FullName));
            var current = ToResult(proj.Name, split);
            var dep = FindProjectDeep(dte, dependencyName, out _);
            if (dep is null)
            {
                return (false, current, $"Project not found: {dependencyName}. Available: {string.Join(", ", available)}");
            }

            if (add)
            {
                if (split.Explicit.ContainsKey(dep.UniqueName))
                {
                    return (true, current, $"{proj.Name} already depends on {dep.Name}, nothing changed.");
                }
                next = [.. split.Explicit.Keys, dep.UniqueName];
            }
            else
            {
                if (split.Implied.ContainsKey(dep.UniqueName))
                {
                    return (false, current, $"{proj.Name} depends on {dep.Name} through a project reference: only removing the reference drops it.");
                }
                if (!split.Explicit.ContainsKey(dep.UniqueName))
                {
                    return (true, current, $"{proj.Name} does not depend on {dep.Name}, nothing changed.");
                }
                next = [.. split.Explicit.Keys.Where(u => !string.Equals(u, dep.UniqueName, StringComparison.OrdinalIgnoreCase))];
            }
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.ChangeProjectDependencyAsync", ex);
            return (false, null, $"Could not read the project dependencies: {ex.Message}");
        }

        return await SetProjectDependenciesAsync(proj.UniqueName, next);
    }

    /// <summary><para>
    /// Every real project of the solution, from the tree. Must be called on the UI thread.
    /// </para>
    /// <para>
    /// The tree rather than an enumeration of BuildDependencies: enumerated, the entries of
    /// SDK-style projects came back with no Project (seen on a live IDE), and an entry that cannot
    /// be named cannot be reported or checked for cycles.
    /// </para></summary>
    private static List<Project> AllProjects(DTE dte)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var projects = new List<Project>();
        foreach (Project p in dte.Solution.Projects) { CollectRealProjects(p, projects, 0); }
        return projects;
    }

    /// <summary>The real projects under a node, descending solution folders, without the
    /// Miscellaneous Files node. Must be called on the UI thread.</summary>
    private static void CollectRealProjects(Project p, List<Project> into, int depth)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (p is null || depth > MaxProjectDepth) { return; }
        if (p.Kind == SolutionFolderKind)
        {
            if (p.ProjectItems is null) { return; }
            foreach (ProjectItem item in p.ProjectItems) { CollectRealProjects(item.SubProject, into, depth + 1); }
            return;
        }
        if (!IsMiscellaneousFiles(p)) { into.Add(p); }
    }

    /// <summary>A project's required projects (UniqueName to display name), split into the ones
    /// the solution file lists for it and the rest. Must be called on the UI thread.</summary>
    private static (Dictionary<string, string> Explicit, Dictionary<string, string> Implied) SplitDependencies(
        SolutionBuild sb, Project proj, Dictionary<string, HashSet<string>> fromFile)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var explicitDeps = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var implied = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var projPath = FullPathOf(proj);
        var inFile = projPath is not null && fromFile.TryGetValue(projPath, out var set) ? set : null;
        if (sb.BuildDependencies.Item(proj.UniqueName)?.RequiredProjects is Array arr)
        {
            foreach (var o in arr)
            {
                if (o is not Project rp || string.IsNullOrEmpty(rp.UniqueName)) { continue; }
                var isExplicit = inFile is not null && FullPathOf(rp) is { } rpPath && inFile.Contains(rpPath);
                (isExplicit ? explicitDeps : implied)[rp.UniqueName] = rp.Name;
            }
        }
        return (explicitDeps, implied);
    }

    private static ProjectDependencies ToResult(string name, (Dictionary<string, string> Explicit, Dictionary<string, string> Implied) split) =>
        new(name,
            [.. split.Explicit.Values.OrderBy(n => n, StringComparer.OrdinalIgnoreCase)],
            [.. split.Implied.Values.OrderBy(n => n, StringComparer.OrdinalIgnoreCase)]);

    /// <summary>The project file's full path, normalised as the solution file parser makes it;
    /// null when the project will not say (unloaded), which classifies it as implied, the side
    /// that is never changed.</summary>
    private static string FullPathOf(Project p)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try
        {
            var full = p.FullName;
            return string.IsNullOrEmpty(full) ? null : Path.GetFullPath(full);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.Warn($"[ide] no path for project '{p.Name}', its dependencies read as implied: {ex.Message}");
            return null;
        }
    }

    /// <summary>A BuildDependency's required projects, UniqueName to display name. Must be called
    /// on the UI thread.</summary>
    private static Dictionary<string, string> RequiredOf(BuildDependency bd)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var required = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (bd?.RequiredProjects is not Array arr) { return required; }
        foreach (var o in arr)
        {
            if (o is Project rp && !string.IsNullOrEmpty(rp.UniqueName)) { required[rp.UniqueName] = rp.Name; }
        }
        return required;
    }

    /// <summary>Add an existing project file to the solution: Solution Explorer's "Add →
    /// Existing Project". The project file must already exist; this does not scaffold one.</summary>
    public async Task<(bool Ok, string Project, string Reason)> AddProjectToSolutionAsync(string projectPath)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        if (dte?.Solution == null) { return (false, null, "No solution open."); }
        if (string.IsNullOrEmpty(projectPath) || !File.Exists(projectPath))
        {
            return (false, null, $"Project file not found on disk: {projectPath}");
        }

        try
        {
            var added = dte.Solution.AddFromFile(projectPath, false);
            dte.Solution.SaveAs(dte.Solution.FullName);
            return (true, added?.Name, null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.AddProjectToSolutionAsync", ex);
            return (false, null, $"Could not add the project: {ex.Message}");
        }
    }

    /// <summary>Remove a project from the solution, leaving its files on disk: the project stops
    /// being built, it is not deleted.</summary>
    public async Task<(bool Ok, string Project, string Reason)> RemoveProjectFromSolutionAsync(string projectName)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        if (dte?.Solution == null) { return (false, null, "No solution open."); }

        var proj = FindProjectDeep(dte, projectName, out var available);
        if (proj == null)
        {
            return (false, null, $"Project not found: {projectName}. Available: {string.Join(", ", available)}");
        }

        try
        {
            var name = proj.Name;
            dte.Solution.Remove(proj);
            dte.Solution.SaveAs(dte.Solution.FullName);
            return (true, name, null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.RemoveProjectFromSolutionAsync", ex);
            return (false, proj.Name, $"Could not remove the project: {ex.Message}");
        }
    }

    /// <summary><para>
    /// Add an existing file on disk to a project, the way Solution Explorer's "Add →
    /// Existing Item" does. Only for projects that list their files: an SDK-style project globs
    /// them in already, and is reported as such rather than being handed a duplicate item.
    /// </para>
    /// <para>
    /// The file must exist: this includes, it does not create. Writing the file and telling the
    /// project about it are separate steps, and merging them would give two ways to write a
    /// file.
    /// </para></summary>
    public async Task<(bool Ok, string Project, string Reason)> AddFileToProjectAsync(string projectName, string filePath)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        if (dte?.Solution == null) { return (false, null, "No solution open."); }

        // Both arguments are checked before either is reported, so two wrong ones cost one call
        // rather than two: fixing the file only to be told the project is wrong as well is a
        // round-trip the caller should not have to pay for.
        var proj = FindProjectDeep(dte, projectName, out var available);
        var missingFile = string.IsNullOrEmpty(filePath) || !File.Exists(filePath);
        if (proj == null || missingFile)
        {
            var problems = new List<string>();
            if (proj == null) { problems.Add($"no project named '{projectName}' (available: {string.Join(", ", available)})"); }
            if (missingFile) { problems.Add($"no file at '{filePath}': write it first, then add it"); }
            return (false, proj?.Name, string.Join("; ", problems));
        }

        try
        {
            if (proj.ProjectItems == null)
            {
                return (false, proj.Name, $"'{proj.Name}' has no item list to add to: its project type manages files itself.");
            }
            if (IsFileInProject(proj, filePath))
            {
                return (true, proj.Name, "Already in the project, nothing to do.");
            }
            proj.ProjectItems.AddFromFile(filePath);
            proj.Save();
            return (true, proj.Name, null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.AddFileToProjectAsync", ex);
            return (false, proj.Name, $"Could not add the file: {ex.Message}");
        }
    }

    /// <summary>Remove a file from a project without deleting it from disk: <c>ProjectItem.Remove</c>,
    /// not <c>Delete</c>. Taking a file out of the build and destroying it are different intents, and
    /// only the first is reversible.</summary>
    public async Task<(bool Ok, string Project, string Reason)> RemoveFileFromProjectAsync(string projectName, string filePath)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        if (dte?.Solution == null) { return (false, null, "No solution open."); }

        var proj = FindProjectDeep(dte, projectName, out var available);
        if (proj == null)
        {
            return (false, null, $"Project not found: {projectName}. Available: {string.Join(", ", available)}");
        }

        try
        {
            var item = FindProjectItem(proj.ProjectItems, filePath);
            if (item == null)
            {
                // The project name was validated just above, so reaching here means the project is
                // right and the file is wrong: the one case where naming the items settles it.
                return (false, proj.Name, $"'{filePath}' is not an item of '{proj.Name}'. {ItemsHint(proj, filePath)}");
            }
            item.Remove();
            proj.Save();
            return (true, proj.Name, null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.RemoveFileFromProjectAsync", ex);
            return (false, proj.Name, $"Could not remove the file: {ex.Message}");
        }
    }

    /// <summary>Find a project by name, descending into solution folders, and collect the names of
    /// all real projects for the not-found message. Must be called on the UI thread.</summary>
    private static Project FindProjectDeep(DTE dte, string name, out List<string> available)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        available = [];
        Project match = null;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (Project p in dte.Solution.Projects)
        {
            CollectStartupCandidate(p, name, available, seen, 0, ref match);
        }
        available.Sort(StringComparer.OrdinalIgnoreCase);
        return match;
    }

    /// <summary>Whether the project already lists this file, by full path. Must be called on the
    /// UI thread.</summary>
    private static bool IsFileInProject(Project proj, string filePath)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        return FindProjectItem(proj.ProjectItems, filePath) != null;
    }

    /// <summary>What the project does hold, for a file that was not in it. Narrowed to the same
    /// extension first: a project runs to hundreds of items, and a caller who got the path wrong
    /// almost always got it wrong for a file of the kind they were after.</summary>
    private static string ItemsHint(Project proj, string filePath)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var all = new List<string>();
        CollectProjectItemPaths(proj.ProjectItems, all);
        if (all.Count == 0) { return "The project has no file items."; }

        var ext = System.IO.Path.GetExtension(filePath);
        var pool = all.FindAll(f => string.Equals(System.IO.Path.GetExtension(f), ext, StringComparison.OrdinalIgnoreCase));
        var sameExt = pool.Count > 0;
        if (!sameExt) { pool = all; }

        pool.Sort(StringComparer.OrdinalIgnoreCase);
        var shown = pool.Count > ItemsHintSample ? pool.GetRange(0, ItemsHintSample) : pool;
        var names = string.Join(", ", shown.ConvertAll(f => $"'{System.IO.Path.GetFileName(f)}'"));
        var more = pool.Count > shown.Count ? $" … and {pool.Count - shown.Count} more" : "";
        return sameExt
            ? $"{ext} items in it: {names}{more}."
            : $"It holds {all.Count} item(s), none of them {ext}: {names}{more}.";
    }

    /// <summary>How many items an ItemsHint names. A project has hundreds; this is enough to spot
    /// the one that was nearly right.</summary>
    private const int ItemsHintSample = 12;

    /// <summary>Every file an item tree holds, flattened. Mirrors FindProjectItem's walk: same
    /// depth guard, same tolerance for an item that will not report its files.</summary>
    private static void CollectProjectItemPaths(ProjectItems items, List<string> into, int depth = 0)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (items == null || depth > MaxProjectDepth) { return; }
        foreach (ProjectItem item in items)
        {
            try
            {
                for (short i = 1; i <= item.FileCount; i++)
                {
                    // A folder is a ProjectItem too and reports its own path: it is not something
                    // the caller could have meant to remove by file name.
                    var path = item.FileNames[i];
                    if (!System.IO.Directory.Exists(path)) { into.Add(path); }
                }
            }
            catch { /* an item that won't report its files has nothing to add */ }

            CollectProjectItemPaths(item.ProjectItems, into, depth + 1);
        }
    }

    /// <summary>Locate a ProjectItem by file path, recursing into folders. Compares the item's own
    /// FileNames(1) rather than its name, so a file added under a different display name is still
    /// found. Must be called on the UI thread.</summary>
    private static ProjectItem FindProjectItem(ProjectItems items, string filePath, int depth = 0)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (items == null || depth > MaxProjectDepth) { return null; }
        foreach (ProjectItem item in items)
        {
            try
            {
                for (short i = 1; i <= item.FileCount; i++)
                {
                    if (string.Equals(item.FileNames[i], filePath, StringComparison.OrdinalIgnoreCase)) { return item; }
                }
            }
            catch { /* an item that won't report its files can't be the one we want */ }

            var nested = FindProjectItem(item.ProjectItems, filePath, depth + 1);
            if (nested != null) { return nested; }
        }
        return null;
    }

    /// <summary>The platform of a solution configuration, read from its first project context:
    /// SolutionConfiguration exposes no platform of its own. Empty when it has no projects.</summary>
    private static string PlatformOf(SolutionConfiguration c)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try
        {
            foreach (SolutionContext sc in c.SolutionContexts) { return sc.PlatformName ?? ""; }
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.Warn($"[ide] could not read the platform of configuration '{c.Name}': {ex.Message}");
        }
        return "";
    }

    /// <summary>Active solution configuration as "name|platform", for reporting what a build
    /// actually compiled. Null when there is no solution or the IDE won't say.</summary>
    private static string ActiveConfigurationName(SolutionBuild sb)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var active = sb?.ActiveConfiguration;
        if (active == null) { return null; }
        var platform = PlatformOf(active);
        return string.IsNullOrEmpty(platform) ? active.Name : $"{active.Name}|{platform}";
    }

    // Walks the same solution-folder graph as CollectProject, so it carries the same cycle guard.
    private static void CollectStartupCandidate(
        Project p, string target, List<string> names, HashSet<string> seen, int depth, ref Project match)
    {
        if (p == null || depth > MaxProjectDepth) { return; }
        if (!seen.Add(ProjectIdentity(p))) { return; }
        if (p.Kind == SolutionFolderKind)
        {
            if (p.ProjectItems == null) { return; }
            foreach (ProjectItem item in p.ProjectItems)
            {
                if (item.SubProject != null)
                {
                    CollectStartupCandidate(item.SubProject, target, names, seen, depth + 1, ref match);
                }
            }
            return;
        }
        if (IsMiscellaneousFiles(p)) { return; }
        names.Add(p.Name);
        // Three spellings, because a caller has three plausible ones to hand: the display name, the
        // solution-relative UniqueName, and the project file's own name, which differs from the
        // display name whenever the .csproj was renamed in the solution but not on disk.
        if (match == null && NameMatchesProject(p, target)) { match = p; }
    }

    /// <summary>The Miscellaneous Files node, by either of the two things that identify it. Must be
    /// called on the UI thread.</summary>
    private static bool IsMiscellaneousFiles(Project p)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (p.Kind == MiscellaneousFilesKind) { return true; }
        try
        {
            return string.Equals(p.UniqueName, MiscellaneousFilesUniqueName, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception)
        {
            // An unloaded project throws on UniqueName; the kind above already had its say.
            return false;
        }
    }

    /// <summary>Whether a project answers to <paramref name="name"/>: by display name, by
    /// UniqueName, or by its project file name without the extension.</summary>
    private static bool NameMatchesProject(Project p, string name)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (string.IsNullOrEmpty(name)) { return false; }
        if (string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase)) { return true; }
        try
        {
            return string.Equals(p.UniqueName, name, StringComparison.OrdinalIgnoreCase)
                || string.Equals(Path.GetFileNameWithoutExtension(p.UniqueName), name, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex)
        {
            // An unloaded project throws on UniqueName; the display name above already had its say.
            OutputWindowLogger.Global.Warn($"[ide] could not read UniqueName of project '{p.Name}': {ex.Message}");
            return false;
        }
    }

    //  Project structure (MCP getProjectStructure)

    /// <summary>Solution tree: each project with its name, kind, file path, and
    /// the source files it contains (recursing into folders). Lets Claude see the
    /// layout without globbing the disk. Skips solution folders' own entry but
    /// recurses their children.</summary>
    public async Task<SolutionStructure> GetProjectStructureAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var result = new SolutionStructure
        {
            SolutionPath = dte?.Solution?.FullName ?? "",
            Projects = [],
        };
        if (dte?.Solution?.Projects == null) { return result; }
        try
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (Project p in dte.Solution.Projects)
            {
                CollectProject(p, result.Projects, seen, 0);
            }
        }
        catch (Exception ex) { OutputWindowLogger.Global.LogException("Ide.GetProjectStructureAsync", ex); }
        // Solution enumeration order is not a stable contract: sort for a repeatable result.
        result.Projects.Sort((a, b) => string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        return result;
    }

    // vsProjectKindSolutionItems / vsProjectKindMisc: a "solution folder": it has
    // no real project, but its ProjectItems may nest sub-projects, so recurse.
    private const string SolutionFolderKind = "{66A26720-8FB5-11D2-AA7E-00C04F688DDE}";

    /// <summary><para>
    /// "Miscellaneous Files", where VS files anything opened from outside the solution
    /// (decompiled sources, the temp files a diff runs on). A Project by type, but not one anybody
    /// can build or add to, so it is no use as an answer to "which project did you mean".
    /// </para>
    /// <para>
    /// Both are checked because the display name is localised ("File esterni" on an Italian IDE)
    /// and the kind alone has burnt us once: vsProjectKindMisc ends 671D, one digit from
    /// vsProjectKindSolutionItems' 6720. Values read from EnvDTE.Constants rather than written
    /// from memory.
    /// </para></summary>
    private const string MiscellaneousFilesKind = "{66A2671D-8FB5-11D2-AA7E-00C04F688DDE}";
    private const string MiscellaneousFilesUniqueName = "<MiscFiles>";

    // A solution folder can nest sub-projects, and nothing stops a hand-written .sln from making
    // that graph cyclic. A StackOverflowException is NOT catchable in .NET: it would take down
    // devenv.exe, while every other failure here degrades to a clean JSON-RPC error. The visited
    // set also stops a project reachable by two paths from being reported twice.
    private const int MaxProjectDepth = 32;

    private static void CollectProject(Project p, List<ProjectNode> into, HashSet<string> seen, int depth)
    {
        if (p == null || depth > MaxProjectDepth) { return; }
        if (!seen.Add(ProjectIdentity(p))) { return; }
        if (p.Kind == SolutionFolderKind)
        {
            if (p.ProjectItems == null) { return; }
            foreach (ProjectItem item in p.ProjectItems)
            {
                if (item.SubProject != null) { CollectProject(item.SubProject, into, seen, depth + 1); }
            }
            return;
        }
        // Miscellaneous Files holds whatever was opened from outside the solution: a decompiled
        // source, the temp files behind an open diff. Listing it as a project puts paths under
        // %TEMP% in an answer about the solution's layout.
        if (IsMiscellaneousFiles(p)) { return; }

        var node = new ProjectNode
        {
            Name = p.Name,
            Path = SafeProjectPath(p),
            Files = [],
        };
        // A file reachable twice (linked item, an item exposing the same path through several
        // FileNames indices) would otherwise be listed twice, seen in a real solution.
        var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try { CollectFiles(p.ProjectItems, files, 0); }
        catch { /* partial tree is fine */ }
        node.Files.AddRange(files);
        // ProjectItems order follows the project file, not a contract.
        node.Files.Sort(StringComparer.OrdinalIgnoreCase);
        into.Add(node);
    }

    /// <summary>Identity for the visited set. <c>UniqueName</c> is the stable one, but it throws
    /// on projects in a transient state (unloaded, still loading): fall back to the path, then
    /// the name, so a hiccup can't make two distinct projects collide on the same empty key.</summary>
    private static string ProjectIdentity(Project p)
    {
        try { if (!string.IsNullOrEmpty(p.UniqueName)) { return "u:" + p.UniqueName; } } catch { }
        var path = SafeProjectPath(p);
        if (!string.IsNullOrEmpty(path)) { return "p:" + path; }
        try { return "n:" + p.Name; } catch { return "?:" + System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(p); }
    }

    private static string SafeProjectPath(Project p)
    {
        try { return p.FullName; } catch { return ""; }
    }

    // Same reasoning as CollectProject, but nested items have no stable identity to dedupe on,
    // so depth is the guard. 64 is far past any real folder nesting.
    private const int MaxItemDepth = 64;

    private static void CollectFiles(ProjectItems items, HashSet<string> into, int depth)
    {
        if (items == null || depth > MaxItemDepth) { return; }
        foreach (ProjectItem item in items)
        {
            try
            {
                // A physical file: FileCount >= 1 with a real path.
                for (short i = 1; i <= item.FileCount; i++)
                {
                    var f = item.FileNames[i];
                    // Left as DTE gives it: LowercaseDrive exists for the lock file, whose
                    // workspaceFolders the CLI compares case-sensitively. Applying it here only
                    // made these paths disagree with solutionPath and the project paths in the
                    // same response, which breaks anyone comparing them as strings.
                    if (!string.IsNullOrEmpty(f) && File.Exists(f)) { into.Add(f); }
                }
            }
            catch { /* skip */ }
            if (item.ProjectItems?.Count > 0)
            {
                CollectFiles(item.ProjectItems, into, depth + 1);
            }
        }
    }

    //  Workspace folders (lock file + getWorkspaceFolders)

    /// <summary>Folders that define the "workspace" for the CLI. VS
    /// doesn't have multi-root workspaces: we return the single
    /// solution folder (or empty when no solution is open, which falls
    /// back to the CLI's own CWD).</summary>
    public async Task<IReadOnlyList<string>> GetWorkspaceFoldersAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        // The package already holds the resolved folder and keeps it current through the solution
        // events: reading DTE.Solution.FullName here would mean re-deriving it, and getting it
        // wrong wherever that property isn't a .sln path (Open Folder mode hands back the folder
        // itself, so taking its directory yields the PARENT).
        var folder = AgentsPackage.Instance?.CurrentSolutionFolder;
        return string.IsNullOrEmpty(folder)
                ? []
                : [PathHelpers.LowercaseDrive(folder)];
    }


    //  Selection (MCP getCurrentSelection)

    /// <summary>The active editor's selection for the MCP tool. Projects the same tracked state as
    /// the badge and the notifications: the DTE reading this replaced reported display columns
    /// (tabs counted as their tab stop) on a different base than every other caller.</summary>
    public async Task<EditorSelection> GetCurrentSelectionAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        return GetCurrentContext()?.ToSelection();
    }

    //  Open editors (MCP getOpenEditors)

    /// <summary>List of files currently open in editor tabs (text only), sorted by path.
    /// Each entry includes active/dirty.</summary>
    public async Task<IReadOnlyList<OpenEditor>> GetOpenEditorsAsync()
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;

        // Enumerate the shell's document-window frames: this is the authoritative
        // list of open tabs (DTE.Documents misses preview / never-clicked tabs
        // whose buffer isn't materialized). Read the path + dirty flag straight
        // off the frame so unmaterialized tabs are included.
        var activePath = dte?.ActiveDocument?.FullName;
        // Language is only available via DTE.Documents; index it for the tabs
        // that have it (best-effort enrichment).
        var langByPath = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (dte?.Documents != null)
        {
            foreach (Document d in dte.Documents)
            {
                if (!string.IsNullOrEmpty(d?.FullName)) { langByPath[d.FullName] = d.Language ?? ""; }
            }
        }

        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var list = new List<OpenEditor>();
        foreach (var frame in DocumentFrames())
        {
            var path = FrameMoniker(frame);
            if (string.IsNullOrEmpty(path) || !seen.Add(path)) { continue; }
            langByPath.TryGetValue(path, out var lang);
            list.Add(new OpenEditor
            {
                FilePath = path,
                IsActive = string.Equals(path, activePath, StringComparison.OrdinalIgnoreCase),
                IsDirty = FrameDirty(frame),
                Language = lang ?? "",
            });
        }
        // GetDocumentWindowEnum gives no ordering guarantee, so sort like every other list tool.
        list.Sort((a, b) => string.Compare(a.FilePath, b.FilePath, StringComparison.OrdinalIgnoreCase));
        return list;
    }

    //  Diagnostics (MCP getDiagnostics)

    /// <summary>Bucket for Error List entries that name no file. Deliberately not a file: URI, so
    /// nothing downstream mistakes it for a path it could open.</summary>
    private const string SolutionLevelUri = "vs-solution:diagnostics";

    /// <summary>Read the IDE's Error List in the LSP shape the Claude CLI
    /// expects (DiagnosticFile[], see <c>parseDiagnosticResult</c>
    /// in the CLI source). Optional URI filter restricts to one file;
    /// <paramref name="severityFilter"/> ("Error"/"Warning"/"Info") drops the
    /// other levels, and <paramref name="maxResults"/> caps the diagnostics
    /// kept. The cap is applied AFTER filtering, so asking for errors under a
    /// pile of warnings still returns the errors.</summary>
    public async Task<IReadOnlyList<DiagnosticFile>> GetDiagnosticsAsync(
        string fileUriFilter, string severityFilter = null, int maxResults = 0)
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = Package.GetGlobalService(typeof(DTE)) as DTE;
        var errors = (dte as DTE2)?.ToolWindows?.ErrorList?.ErrorItems;
        if (errors == null) { return []; }

        var byFile = new Dictionary<string, List<Diagnostic>>(StringComparer.OrdinalIgnoreCase);
        for (int i = 1; i <= errors.Count; i++)  // ErrorItems is 1-based
        {
            ErrorItem item;
            try { item = errors.Item(i); } catch { continue; }
            if (item == null) { continue; }
            // No file name: a project- or solution-level entry (an unresolved reference, a project
            // that would not load a file). Dropping those lost 14 of 232 items on this solution,
            // and they are the ones a caller cannot find any other way: file-level diagnostics at
            // least surface again when that file is opened. They group under a marker URI rather
            // than an empty one, which the CLI's parseDiagnosticResult would treat as a real path.
            var file = item.FileName ?? "";
            var fileless = string.IsNullOrEmpty(file);
            if (fileless)
            {
                if (!string.IsNullOrEmpty(fileUriFilter)) { continue; }
                file = SolutionLevelUri;
            }
            var severity = SeverityToLsp(item.ErrorLevel);
            if (!string.IsNullOrEmpty(severityFilter)
                && !severity.Equals(severityFilter, StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }
            // VS gives 1-based line+col; LSP wants 0-based + end coords.
            var lineZero = Math.Max(0, item.Line - 1);
            var colZero = Math.Max(0, item.Column - 1);
            var diag = new Diagnostic
            {
                // HTML-decode: the Error List sometimes returns descriptions with
                // HTML entities (XAML-prepared); without decoding Claude misreads
                // e.g. `/&quot;/g` instead of `/"/g`.
                Message = System.Net.WebUtility.HtmlDecode(item.Description ?? ""),
                Severity = severity,
                Range = new DiagnosticRange
                {
                    Start = new DiagnosticPosition { Line = lineZero, Character = colZero },
                    End = new DiagnosticPosition { Line = lineZero, Character = colZero + 1 },
                },
                Source = item.Project ?? null,
                Code = ExtractCode(item.Description),
            };
            if (!byFile.TryGetValue(file, out var bucket)) { byFile[file] = bucket = []; }
            bucket.Add(diag);
        }

        var result = new List<DiagnosticFile>(byFile.Count);
        foreach (var kv in byFile)
        {
            var uri = kv.Key == SolutionLevelUri ? SolutionLevelUri : PathHelpers.ToFileUri(kv.Key);
            if (!string.IsNullOrEmpty(fileUriFilter) && !PathHelpers.UrisEquivalent(fileUriFilter, uri)) { continue; }
            result.Add(new DiagnosticFile { Uri = uri, Diagnostics = kv.Value });
        }
        // Dictionary iteration order is unspecified: sort by file for a stable result.
        result.Sort((a, b) => string.CompareOrdinal(a.Uri, b.Uri));
        // Cap after sorting so truncation is deterministic, and count diagnostics
        // rather than files: one file can carry hundreds on its own.
        if (maxResults > 0)
        {
            var kept = 0;
            for (int i = 0; i < result.Count; i++)
            {
                var diags = result[i].Diagnostics;
                if (kept + diags.Count <= maxResults) { kept += diags.Count; continue; }
                var room = maxResults - kept;
                if (room > 0)
                {
                    result[i] = new DiagnosticFile { Uri = result[i].Uri, Diagnostics = [.. diags.Take(room)] };
                    result.RemoveRange(i + 1, result.Count - i - 1);
                }
                else { result.RemoveRange(i, result.Count - i); }
                break;
            }
        }
        return result;
    }

    internal static string SeverityToLsp(vsBuildErrorLevel level) => level switch
    {
        vsBuildErrorLevel.vsBuildErrorLevelHigh => "Error",
        vsBuildErrorLevel.vsBuildErrorLevelMedium => "Warning",
        vsBuildErrorLevel.vsBuildErrorLevelLow => "Info",
        _ => "Info",
    };

    /// <summary>True if the file is open in a visible document-window frame: drives the post-edit
    /// diagnostics wait timing (visible editors settle faster than background ones). Reuses the same
    /// frame enumeration as GetOpenEditorsAsync/SaveDocumentAsync; any failure degrades to false
    /// (the caller then falls back to the slower, safe single-wait timing).</summary>
    public async Task<bool> IsFileVisible(string filePath)
    {
        if (string.IsNullOrEmpty(filePath)) { return false; }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        try
        {
            var target = PathHelpers.FromFileUri(filePath);
            foreach (var frame in DocumentFrames())
            {
                if (!PathEquals(FrameMoniker(frame), target)) { continue; }
                return frame.IsVisible() == VSConstants.S_OK;
            }
        }
        catch (Exception ex) { OutputWindowLogger.Global.LogException("Ide.IsFileVisible", ex); }
        return false;
    }

    // The Error List has no error-code field; VS embeds it as a "CS0103: ..." prefix in the
    // description. Pull it out so diagnostics carry a stable code (empty when absent).
    private static string ExtractCode(string description)
    {
        if (string.IsNullOrEmpty(description)) { return ""; }
        var m = System.Text.RegularExpressions.Regex.Match(description, @"^([A-Za-z]{2,}\d+)\b");
        return m.Success ? m.Groups[1].Value : "";
    }

    //  Open file (MCP openFile)

    /// <summary>Open a file in the editor. Optionally selects a range
    /// matching <paramref name="startText"/> through <paramref name="endText"/>
    /// (text-pattern selection: what the CLI uses to point at code
    /// it's discussing). With <paramref name="preview"/> the file opens in the preview tab, the one the next file opened that way
    /// replaces, unless it is open already or Visual Studio's own setting for preview tabs is off.</summary>
    public async Task<bool> OpenFileAsync(
        string filePath, int startLine, int endLine, bool activate, bool preview = false)
    {
        // In the spelling the IDE has the file under: a path through the real folder of a linked solution would open a second copy,
        // as a miscellaneous file, beside the project item.
        filePath = SolutionPaths.ToLogical(PathHelpers.FromFileUri(filePath));
        if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath)) { return false; }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        if (Package.GetGlobalService(typeof(DTE)) is not DTE dte) { return false; }
        try
        {
            var window = preview ? OpenInPreviewTab(filePath) : null;
            window ??= dte.ItemOperations.OpenFile(filePath, EnvDTE.Constants.vsViewKindCode);
            if (activate) { window?.Activate(); }
            // Select whole lines. Line-based only: Claude reasons in line numbers (Read returns
            // "N: content"), so a text match would be awkward and ambiguous when a line repeats.
            if (startLine > 0 && window?.Document?.Selection is TextSelection sel)
            {
                var lastLine = endLine >= startLine ? endLine : startLine;
                sel.MoveToLineAndOffset(startLine, 1, false);
                sel.MoveToLineAndOffset(lastLine, 1, true);
                sel.EndOfLine(true);
            }
            return true;
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.OpenFile", ex);
            return false;
        }
    }

    // DTE's OpenFile always makes a tab of its own. A document opened inside this scope goes to the preview tab, as a file does that is
    // clicked once in Solution Explorer. Null when that did not work (the file's editor has no Code view, say): the caller opens it as
    // it always did, so the file is shown either way.
    private static EnvDTE.Window OpenInPreviewTab(string filePath)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try
        {
            IVsWindowFrame frame;
            using (new NewDocumentStateScope(__VSNEWDOCUMENTSTATE.NDS_Provisional, VSConstants.NewDocumentStateReason.Navigation))
            {
                VsShellUtilities.OpenDocument(ServiceProvider.GlobalProvider, filePath, VSConstants.LOGVIEWID.Code_guid, out _, out _, out frame);
            }
            frame?.Show();
            return frame is null ? null : VsShellUtilities.GetWindowObject(frame);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.Warn($"[ide] {filePath} could not be opened in the preview tab, opening it in a tab of its own: {ex.Message}");
            return null;
        }
    }


    //  Restoring a file (the Changes list's Undo)

    /// <summary>Put an open document's text back, as one edit in its buffer (Ctrl+Z gives back what
    /// was there), then save it through the document's own doc-data so format-on-save and the like
    /// run as they would for the user. <see cref="DocumentReplaceResult.NotOpen"/> is an ordinary
    /// answer: the caller then writes the file on disk, where VS has no copy to disagree with.</summary>
    public async Task<DocumentReplaceResult> ReplaceDocumentTextAsync(string filePath, string text)
    {
        filePath = PathHelpers.FromFileUri(filePath);
        if (string.IsNullOrEmpty(filePath)) { return DocumentReplaceResult.NotOpen; }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        try
        {
            foreach (var frame in DocumentFrames())
            {
                if (!PathEquals(FrameMoniker(frame), filePath)) { continue; }

                var buffer = DocumentBuffer(frame);
                if (buffer is null || buffer.IsReadOnly(0)) { return DocumentReplaceResult.Unsupported; }
                using (var edit = buffer.CreateEdit())
                {
                    if (!edit.Replace(0, buffer.CurrentSnapshot.Length, text))
                    {
                        edit.Cancel();
                        return DocumentReplaceResult.Unsupported;
                    }
                    edit.Apply();
                }
                return await SaveDocumentAsync(filePath) || !FrameDirty(frame)
                    ? DocumentReplaceResult.Replaced
                    : DocumentReplaceResult.ReplacedNotSaved;
            }
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException("Ide.ReplaceDocumentText", ex);
            return DocumentReplaceResult.Unsupported;
        }
        return DocumentReplaceResult.NotOpen;
    }

    /// <summary>Close every tab showing a file, without saving: used where the file is about to be
    /// deleted, so a prompt to save it would be absurd. False when it was not open.</summary>
    public async Task<bool> CloseDocumentAsync(string filePath)
    {
        filePath = PathHelpers.FromFileUri(filePath);
        if (string.IsNullOrEmpty(filePath)) { return false; }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var closed = false;
        try
        {
            foreach (var frame in DocumentFrames())
            {
                if (!PathEquals(FrameMoniker(frame), filePath)) { continue; }
                frame.CloseFrame((uint)__FRAMECLOSE.FRAMECLOSE_NoSave);
                closed = true;
            }
        }
        catch (Exception ex) { OutputWindowLogger.Global.LogException("Ide.CloseDocument", ex); }
        return closed;
    }

    /// <summary>The text buffer behind a document window, or null when it is not a text document
    /// (a designer, an image).</summary>
    private ITextBuffer DocumentBuffer(IVsWindowFrame frame)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (_editorAdapters is null) { return null; }
        if (frame.GetProperty((int)__VSFPROPID.VSFPROPID_DocData, out var data) != VSConstants.S_OK) { return null; }

        var vsBuffer = data as IVsTextBuffer;
        if (vsBuffer is null && data is IVsTextBufferProvider provider
            && provider.GetTextBuffer(out var lines) == VSConstants.S_OK)
        {
            vsBuffer = lines;
        }
        return vsBuffer is null ? null : _editorAdapters.GetDocumentBuffer(vsBuffer);
    }

    //  Diff (used by both MCP openDiff and the WebView chat)

    /// <summary><para>
    /// Open a side-by-side diff between an existing file and
    /// proposed new content. Delegates to <see cref="IdeDiffViewer"/>
    /// (single implementation, used by both the MCP server and the
    /// WebView chat).
    /// </para>
    /// <para>
    /// Blocks until the user resolves the diff (Accept/Reject InfoBar,
    /// save-to-apply, or close-to-reject); see <see cref="IdeDiffViewer"/>.
    /// </para></summary>
    public Task<IdeDiffViewer.DiffResult> OpenDiffAsync(
        string oldFilePath, string newFilePath, string newFileContents, string tabName)
        => IdeDiffViewer.Instance.OpenAsync(oldFilePath, newFilePath, newFileContents, tabName);

    /// <summary>Show a diff between two strings (used by the WebView chat path, which has both
    /// contents in memory). Wrapper around <see cref="OpenDiffAsync"/> with a synthetic
    /// <c>old</c> path written to temp. <paramref name="toolUseId"/> identifies the frame so it
    /// can later be closed by request rather than by "whichever was last".
    /// <para>The labels are the caller's because the same viewer serves two questions: a pending
    /// edit is "Original" against "Proposed", while a rewind preview is the copy from before a
    /// message against what is on disk now: calling that one "Proposed" would say the opposite of
    /// the truth.</para></summary>
    public Task ShowDiffAsync(string toolUseId, string filePath, string oldContent, string newContent, string leftLabel, string rightLabel)
        => IdeDiffViewer.Instance.ShowFromContentsAsync(toolUseId, filePath, oldContent, newContent, leftLabel, rightLabel);

    /// <summary>Close the diff opened for a given tool_use, if any. Used when its permission is
    /// answered: a diff the user opened themselves is never touched.</summary>
    public void CloseDiffFor(string toolUseId) => IdeDiffViewer.Instance.CloseDiffFor(toolUseId);

    /// <summary>Close a specific diff tab by its <paramref name="tabName"/>.
    /// Looks up the frame in <see cref="IdeDiffViewer"/>'s open-frames
    /// registry; we never match by caption (which would risk closing
    /// one of our own panes or any other tab whose title happens to
    /// contain "Claude Code").</summary>
    public Task<bool> CloseTabAsync(string tabName)
        => IdeDiffViewer.Instance.CloseTabAsync(tabName);

    /// <summary>Close every diff frame opened by us. Iterates the
    /// open-frames registry so we close ONLY our diffs.</summary>
    public Task<int> CloseAllDiffTabsAsync()
        => IdeDiffViewer.Instance.CloseAllAsync();

    //  Format / organize (MCP formatDocument / organizeImports)

    /// <summary>Run VS's <c>Edit.FormatDocument</c> command on the given
    /// file. Identical to the user pressing Ctrl+K, Ctrl+D, respects
    /// .editorconfig, analyzer rules, and language-specific formatters.
    /// Opens the file if it isn't already to give the formatter a live
    /// document to act on.</summary>
    public Task<(bool Ok, string Reason)> FormatDocumentAsync(string filePath)
        => RunOnActiveDocumentAsync(filePath, "Edit.FormatDocument");

    /// <summary>Run VS's <c>Edit.RemoveAndSort</c> command (organize +
    /// remove unused usings/imports). Same caveat as
    /// <see cref="FormatDocumentAsync"/>: file is opened for the
    /// language service to do its work.</summary>
    public Task<(bool Ok, string Reason)> OrganizeImportsAsync(string filePath)
        => RunOnActiveDocumentAsync(filePath, "Edit.RemoveAndSort");

    /// <summary>Run VS's Code Cleanup on a file (Ctrl+K, Ctrl+E), applying the
    /// fixers of the user's default cleanup profile. The profile isn't
    /// selectable here: <c>ExecuteCommand</c> always runs the default one.
    /// Which fixers actually exist depends on the language: rich for C#/VB,
    /// little to nothing elsewhere, so success only means the command ran.</summary>
    public Task<(bool Ok, string Reason)> RunCleanupAsync(string filePath)
        => RunOnActiveDocumentAsync(filePath, "Edit.CodeCleanup");

    /// <summary>True when the path lies inside the open solution's folder. These commands rewrite
    /// the file, and File.Exists alone would let any path on disk through: a wrong guess that
    /// happens to exist (a same-named file in another repo) would be reformatted with nothing to
    /// show for it. Compares canonical paths, or <c>solution\..\..\elsewhere</c> would pass.</summary>
    private static bool IsInsideSolution(DTE dte, string filePath)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var solutionPath = dte?.Solution?.FullName;
        if (string.IsNullOrEmpty(solutionPath)) { return false; }
        var root = Path.GetDirectoryName(solutionPath);
        if (string.IsNullOrEmpty(root)) { return false; }
        try
        {
            var fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            var fullFile = Path.GetFullPath(filePath);
            return fullFile.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex)
        {
            // A malformed path can't be shown to be inside the solution; treat it as outside.
            OutputWindowLogger.Global.LogException("Ide.IsInsideSolution", ex);
            return false;
        }
    }

    /// <summary>Run a VS command against one file. Reports why it did not run rather than a bare
    /// false: Edit.CodeCleanup in particular is refused outright by some installations, and
    /// "success: false" alone leaves no way to tell that from a wrong path.</summary>
    private async Task<(bool Ok, string Reason)> RunOnActiveDocumentAsync(string filePath, string dteCommand)
    {
        filePath = PathHelpers.FromFileUri(filePath);
        if (string.IsNullOrEmpty(filePath)) { return (false, "No file path given."); }
        if (!File.Exists(filePath)) { return (false, $"No file at '{filePath}'."); }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        if (Package.GetGlobalService(typeof(DTE)) is not DTE dte) { return (false, "Visual Studio automation is not available."); }
        if (!IsInsideSolution(dte, filePath))
        {
            OutputWindowLogger.Global.Warn($"[mcp] {dteCommand} refused: '{filePath}' is outside the open solution");
            return (false, $"'{filePath}' is outside the open solution: these commands rewrite the file, " +
                           "so they only run on files the solution owns.");
        }
        try
        {
            var window = dte.ItemOperations.OpenFile(filePath, EnvDTE.Constants.vsViewKindCode);
            window?.Activate();
            dte.ExecuteCommand(dteCommand);
            return (true, null);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.LogException($"Ide.{dteCommand}", ex);
            // VS refuses a command it cannot run right now: no cleanup profile configured, the
            // language service without that fixer, a modal dialog in the way, and the message it
            // throws with is the only account of which.
            return (false, $"{dteCommand} did not run: {ex.Message}");
        }
    }
}
