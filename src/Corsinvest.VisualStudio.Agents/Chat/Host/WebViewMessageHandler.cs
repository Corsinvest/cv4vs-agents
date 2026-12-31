/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Core.Changes;
using Corsinvest.VisualStudio.Agents.Core.Client;
using Corsinvest.VisualStudio.Agents.Core.Panes;
using Corsinvest.VisualStudio.Agents.Core.Sessions;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json.Linq;
using System;

namespace Corsinvest.VisualStudio.Agents.Chat.Host;

/// <summary>
/// Handles all messages received from the WebView JS and dispatches the appropriate action.
/// </summary>
internal sealed partial class WebViewMessageHandler(WebViewBridge bridge,
                                                   IClaudeClient client,
                                                   PaneEntry entry,
                                                   OutputWindowLogger log,
                                                   Func<string, string> taskOutputPathOf,
                                                   SessionChanges changes)
{
    // Subscribe to the stats indexer's completion once (first GetStats), so we forward a
    // StatsIndexDone notification to this WebView when a background pass finishes.
    private bool _statsIndexHooked;

    // The `@` picker's listing for this pane. Options are read when a build starts, on this thread.
    private readonly FileIndex _fileIndex = new((root, ct) =>
        WorkspaceFileLister.ListAsync(root, Options.AgentsOptions.Chat.UseGitIgnore, ct));

    /// <summary>This session's Claude paths, from the pane's entry (always set: created by
    /// PaneLauncher before the pane loads, so it never NREs). Evaluate on the ORIGIN thread
    /// (before/outside any Task.Run), not on a background thread.</summary>
    private ClaudePaths PaneClaudePaths => entry.ClaudePaths;

    /// <summary>Build a SessionManager keyed on this session's config-dir and working directory.
    /// New instance per call: these are single-session reads, so the scan cache a long-lived
    /// instance would keep is of no use to them.
    /// <para>The pane's directory, not the client's: the client follows the CLI process, which a
    /// `cd` inside a Bash call moves, while the transcript stays in the folder the session was
    /// launched from. Keyed on the client it would look for the .jsonl under a directory the CLI
    /// never writes to.</para></summary>
    private SessionManager Sessions => new(PaneClaudePaths, entry.WorkingDirectory, log);

    // id is the request/response correlation id (null for notifications). The request cases echo
    // it back via bridge.SendResponse(channel, id, dto); the rest ignore it.
    public void Handle(string type, JObject data, int? id)
    {
        switch (type)
        {
            case BridgeMessages.FromWebView.Cli.SendPrompt:
                HandleSendPrompt(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.RespondPermission:
                HandleRespondPermission(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.SetSendSelection:
                HandleSetSendSelection(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.ApplyFlagSettings:
                HandleApplyFlagSettings(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.SetMaxThinkingTokens:
                HandleSetMaxThinkingTokens(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.Stop:
                HandleStop(data, id);
                break;
            case BridgeMessages.FromWebView.Cli.CancelPrompt:
                HandleCancelPrompt(data, id);
                break;
            case BridgeMessages.FromWebView.Cli.SideQuestion:
                HandleSideQuestion(data, id);
                break;
            case BridgeMessages.FromWebView.Cli.CancelSideQuestion:
                client.CancelSideQuestion(data.ToObject<Contracts.CancelSideQuestionRequest>()?.Id ?? "");
                break;

            case BridgeMessages.FromWebView.Cli.UpdateInstall:
                HandleUpdateInstall(data, id);
                break;

            case BridgeMessages.FromWebView.Open.IdeFile:
                HandleIdeFile(data, id);
                break;

            case BridgeMessages.FromWebView.File.GetSuggestions:
                HandleGetSuggestions(data, id);
                break;

            case BridgeMessages.FromWebView.File.GetSymbolSuggestions:
                HandleGetSymbolSuggestions(data, id);
                break;

            case BridgeMessages.FromWebView.File.ResolveSymbolRange:
                HandleResolveSymbolRange(data, id);
                break;

            case BridgeMessages.FromWebView.Open.ToolOutput:
                HandleToolOutput(data, id);
                break;

            case BridgeMessages.FromWebView.Open.TaskOutput:
                HandleTaskOutputOpen(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.GetSubagent:
                HandleGetSubagent(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.ListSubagents:
                HandleListSubagents(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.GetImage:
                HandleGetImage(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.GetCompactSummary:
                HandleGetCompactSummary(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.GetUsage:
                HandleGetUsage(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.GetContextUsage:
                HandleGetContextUsage(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.StartStatsIndex:
                HandleStartStatsIndex(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.GetStats:
                HandleGetStats(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.SubagentCancel:
                HandleSubagentCancel(data, id);
                break;
            case BridgeMessages.FromWebView.Chat.GetTaskOutput:
                HandleGetTaskOutput(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.SubagentDetach:
                HandleSubagentDetach(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.PromptDraftActivity:
                _ = client?.NotePromptDraftActivityAsync();
                break;

            case BridgeMessages.FromWebView.Chat.SetPromptSuggestionsPaused:
                _ = client?.SetPromptSuggestionsPausedAsync(data.ToObject<Contracts.SetPromptSuggestionsPausedNotification>().Paused);
                break;

            case BridgeMessages.FromWebView.Chat.GetHistory:
                HandleGetHistory(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.OpenAttachment:
                HandleOpenAttachment(data, id);
                break;

            case BridgeMessages.FromWebView.Chat.OpenDocument:
                HandleOpenDocument(data, id);
                break;

            case BridgeMessages.FromWebView.Open.DiffDialog:
                HandleDiffDialog(data, id);
                break;

            case BridgeMessages.FromWebView.Open.Plan:
                HandleOpenPlan(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.SetPermissionMode:
                HandleSetPermissionMode(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.SetModel:
                HandleSetModel(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.SetRemoteControl:
                _ = HandleSetRemoteControlAsync(data, id);
                break;

            case BridgeMessages.FromWebView.Cli.SetRemoteControlAtStartup:
                _ = HandleSetRemoteControlAtStartupAsync(data, id);
                break;

            case BridgeMessages.FromWebView.Session.Fork:
                HandleFork(data, id);
                break;

            case BridgeMessages.FromWebView.Session.Rewind:
                HandleRewind(data, id);
                break;

            case BridgeMessages.FromWebView.Session.RewindDiff:
                HandleRewindDiff(data, id);
                break;

            case BridgeMessages.FromWebView.Session.GetRewindPoints:
                HandleGetRewindPoints(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.Get:
                HandleGetChangedFiles(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.Open:
                HandleOpenChangedFile(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.Keep:
                HandleKeepChangedFile(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.Undo:
                HandleUndoChangedFile(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.KeepAll:
                HandleKeepAllChangedFiles(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.UndoAll:
                HandleUndoAllChangedFiles(data, id);
                break;

            case BridgeMessages.FromWebView.ChangedFiles.ReviewAll:
                HandleReviewAllChangedFiles(data, id);
                break;

            case BridgeMessages.FromWebView.Open.IdeOutputWindow:
                HandleIdeOutputWindow(data, id);
                break;

            case BridgeMessages.FromWebView.Open.ExternalUrl:
                HandleExternalUrl(data, id);
                break;

            case BridgeMessages.FromWebView.Open.ExtensionUpdates:
                Core.ExtensionUpdate.OpenUpdates();
                break;

            case BridgeMessages.FromWebView.Open.Options:
                HandleOptions(data, id);
                break;

            case BridgeMessages.FromWebView.Ui.SetViewMode:
                HandleSetViewMode(data, id);
                break;

            case BridgeMessages.FromWebView.Open.CliTerminal:
                HandleCliTerminal(data, id);
                break;

            case BridgeMessages.FromWebView.Open.SessionHistory:
                HandleSessionHistory(data, id);
                break;

            case BridgeMessages.FromWebView.Open.ChatPane:
                HandleChatPane(data, id);
                break;

            case BridgeMessages.FromWebView.Plugins.List:
                HandlePluginList(id);
                break;
            case BridgeMessages.FromWebView.Plugins.MarketplaceList:
                HandleMarketplaceList(id);
                break;
            case BridgeMessages.FromWebView.Plugins.Install:
                HandleInstall(data, id);
                break;
            case BridgeMessages.FromWebView.Plugins.Uninstall:
                HandleUninstall(data, id);
                break;
            case BridgeMessages.FromWebView.Plugins.Update:
                HandleUpdate(data, id);
                break;
            case BridgeMessages.FromWebView.Plugins.SetEnabled:
                HandleSetEnabled(data, id);
                break;
            case BridgeMessages.FromWebView.Plugins.MarketplaceAdd:
                HandleMarketplaceAdd(data, id);
                break;
            case BridgeMessages.FromWebView.Plugins.MarketplaceRemove:
                HandleMarketplaceRemove(data, id);
                break;
            case BridgeMessages.FromWebView.Plugins.MarketplaceRefresh:
                HandleMarketplaceRefresh(data, id);
                break;
        }
    }

    /// <summary>Forward the stats indexer's completion to this WebView (once). When a background
    /// pass finishes the cache is up to date, so the dialog re-reads. Marshals to the UI thread.</summary>
    private void HookStatsIndexer()
    {
        if (_statsIndexHooked) { return; }
        _statsIndexHooked = true;
        Core.Stats.StatsService.IndexingCompleted += OnStatsIndexingCompleted;
    }

    // Named (not a lambda) so DisposeHandler can -= it: otherwise the static StatsService event
    // keeps this handler (and the WebView bridge) alive after the pane closes.
    private void OnStatsIndexingCompleted()
        => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            bridge.Send(BridgeMessages.ToWebView.Chat.StatsIndexDone, new { });
        }).FileAndForget(nameof(WebViewMessageHandler));

    // Called from ChatPaneControl.DisposeCore: drop the static-event subscription.
    public void Dispose()
    {
        if (_statsIndexHooked) { Core.Stats.StatsService.IndexingCompleted -= OnStatsIndexingCompleted; }
        // The RDT holds the listener, and through it this handler and the bridge: left advised, a
        // closed pane would stay alive and keep hearing every save in the IDE.
        DisposePlanSaveListener();
        _fileIndex.Dispose();
    }

}
