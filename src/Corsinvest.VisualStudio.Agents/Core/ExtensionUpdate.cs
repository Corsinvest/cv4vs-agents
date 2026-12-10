/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Helpers;
using Microsoft.VisualStudio.Shell;
using Microsoft.VisualStudio.Threading;
using Newtonsoft.Json.Linq;
using System;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Core;

/// <summary>
/// <para>
/// Tells the user a newer release of this extension is on the Marketplace. Only tells: a VSIX
/// cannot be installed into the Visual Studio that is running it, so the button hands over to
/// Manage Extensions, which schedules the update for when VS closes.
/// </para>
/// <para>
/// The remote truth is the Marketplace's public gallery query, the same endpoint VS itself asks.
/// It lists stable releases only: previews are not uploaded there.
/// </para>
/// </summary>
internal static class ExtensionUpdate
{
    private const string QueryUrl = "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery";

    /// <summary>filterType 7 is the exact item name; flags 1 asks for the versions, newest
    /// first, and nothing else (about 2.5 KB).</summary>
    private static readonly string QueryBody =
        $$"""{"filters":[{"criteria":[{"filterType":7,"value":"{{AppConstants.MarketplaceItemName}}"}]}],"flags":1}""";

    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    /// <summary>Once per VS, on whichever chat opens first: same rule as the CLI's notice.</summary>
    private static bool _told;

    /// <summary>The newer version to announce, or <c>null</c> when there is nothing to say:
    /// already current, already told this VS session, offline,
    /// unparseable.
    /// <para>Never throws: a version check must not be able to break the pane that awaits it.</para></summary>
    public static async Task<(string Latest, string Local)?> CheckAsync()
    {
        if (_told) { return null; }
        // Off the caller's thread, which is the UI thread: building the request is not free on .NET Framework.
        await TaskScheduler.Default;

        var local = BuildInfo.Version;
        var latest = await FetchLatestAsync();
        if (string.IsNullOrEmpty(latest) || !SemVer.IsNewer(latest, local)) { return null; }

        _told = true;
        return (latest, local);
    }

    /// <summary>The "is available" row, for the chat.</summary>
    internal static string AvailableChatMessage(string latest, string local)
        => $"{AppConstants.AppName} {latest} is available (you have {local})";

    /// <summary>The newest version in a gallery query response, or <c>null</c> when it has none.</summary>
    internal static string ParseLatest(string json)
        => (string)JObject.Parse(json).SelectToken("results[0].extensions[0].versions[0].version");

    /// <summary>Manage Extensions, where the update is one click and VS installs it on exit. The
    /// Marketplace page when the command is not there: its download works too, once VS is closed.
    /// <para>A preview goes straight to the page: installed by hand, it has no gallery behind it, so
    /// Manage Extensions offers it no update, and it carries the release's digits-only version, so
    /// VS takes the stable one for already installed until the preview is uninstalled.</para>
    /// Fire-and-forget; switches to the UI thread itself.</summary>
    public static void OpenUpdates() => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
    {
        if (BuildInfo.IsPreRelease)
        {
            ShellHelpers.OpenExternal(AppConstants.MarketplaceUrl);
            return;
        }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var dte = (EnvDTE.DTE)Package.GetGlobalService(typeof(EnvDTE.DTE));
        var name = FindManageExtensionsCommand(dte, out var candidates);
        try
        {
            if (name is null)
            {
                throw new InvalidOperationException($"no command named {ManageExtensionsName}; extension commands: {candidates}");
            }
            OutputWindowLogger.Global.Debug(() => $"[ext] running {name}");
            dte.ExecuteCommand(name);
        }
        catch (Exception ex)
        {
            OutputWindowLogger.Global.Warn($"[ext] Manage Extensions failed, opening the Marketplace: {ex.Message}");
            ShellHelpers.OpenExternal(AppConstants.MarketplaceUrl);
        }
    }).FileAndForget(nameof(ExtensionUpdate));

    private const string ManageExtensionsName = "ManageExtensions";

    /// <summary>The command's canonical name, looked up rather than written down: it is not the
    /// same in every Visual Studio. <paramref name="candidates"/> lists the commands that mention
    /// extensions, for the log when none matches.</summary>
    private static string FindManageExtensionsCommand(EnvDTE.DTE dte, out string candidates)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var found = new System.Collections.Generic.List<string>();
        string match = null;
        foreach (EnvDTE.Command cmd in dte.Commands)
        {
            string name;
            try { name = cmd.Name; } catch { continue; /* some commands throw on Name */ }
            if (string.IsNullOrEmpty(name) || name.IndexOf("Extension", StringComparison.OrdinalIgnoreCase) < 0) { continue; }
            found.Add(name);
            // Bare "ManageExtensions" in VS 2026; a category prefix is allowed for other versions.
            if (match is null
                && (name.Equals(ManageExtensionsName, StringComparison.OrdinalIgnoreCase)
                    || name.EndsWith("." + ManageExtensionsName, StringComparison.OrdinalIgnoreCase)))
            {
                match = name;
            }
        }
        found.Sort(StringComparer.OrdinalIgnoreCase);
        candidates = string.Join(", ", found);
        return match;
    }

    private static async Task<string> FetchLatestAsync()
    {
        try
        {
            // VS runs on .NET Framework, whose default is still SSL3/TLS1.0: the gallery needs 1.2.
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            using var http = new HttpClient { Timeout = Timeout };
            http.DefaultRequestHeaders.Add("User-Agent", $"{AppConstants.AppId}/{BuildInfo.Version}");
            // Without the api-version the gallery answers with an older shape.
            http.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "application/json;api-version=3.0-preview.1");
            using var content = new StringContent(QueryBody, Encoding.UTF8, "application/json");
            using var response = await http.PostAsync(QueryUrl, content);
            response.EnsureSuccessStatusCode();
            return ParseLatest(await response.Content.ReadAsStringAsync());
        }
        catch (Exception ex)
        {
            // Offline, proxy, Marketplace down: the user asked for a chat, not for this.
            OutputWindowLogger.Global.Warn($"[ext] update check failed: {ex.Message}");
            return null;
        }
    }
}
