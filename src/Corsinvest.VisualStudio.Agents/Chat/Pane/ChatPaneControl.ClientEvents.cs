/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Chat.Host;
using Corsinvest.VisualStudio.Agents.Core.Changes;
using Corsinvest.VisualStudio.Agents.Core.Client;
using Corsinvest.VisualStudio.Agents.Core.Panes;
using Corsinvest.VisualStudio.Agents.Core.Sessions;
using Corsinvest.VisualStudio.Agents.Helpers;
using Corsinvest.VisualStudio.Agents.Ide;
using Corsinvest.VisualStudio.Agents.Options;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Chat.Pane;

/// <summary>
/// ChatPaneControl, client-event side: subscribes to the ClaudeClient events
/// (Attach/Detach) and translates each one (result, models, deltas, rate-limit,
/// process lifecycle, …) into WebView bridge messages. The control/lifecycle and
/// the UI→CLI direction live in ChatPaneControl.xaml.cs.
/// </summary>
public partial class ChatPaneControl
{
    private void AttachClientEvents(IClaudeClient c)
    {
        c.CliStateReceived += OnCliStateReceived;
        c.ModelsReceived += OnModelsReceived;
        c.AssistantMessageReceived += OnAssistantMessage;
        c.UserMessageReceived += OnUserMessage;
        c.PromptLifecycleChanged += OnPromptLifecycleChanged;
        c.ResultReceived += OnResult;
        c.ToolPermissionRequested += OnToolPermissionRequested;
        c.ToolPermissionCancelled += OnToolPermissionCancelled;
        c.ToolPermissionResolved += OnToolPermissionResolved;
        c.ActivityObserved += OnActivityObserved;
        c.AssistantTextDelta += OnAssistantTextDelta;
        c.AssistantThinkingDelta += OnAssistantThinkingDelta;
        c.ToolProgressReceived += OnToolProgress;
        c.SystemMessageReceived += OnSystemMessage;
        c.SessionIdChanged += OnSessionIdChanged;
        c.PermissionModeChanged += OnPermissionModeChanged;
        c.ConversationReset += OnConversationReset;
        c.Error += OnClientError;
        c.ProcessStarted += OnProcessStarted;
        c.ProcessExited += OnProcessExited;
        c.HookCallbackRequested += OnHookCallback;
        c.RateLimitReceived += OnRateLimit;
        c.PromptSuggestionReceived += OnPromptSuggestion;
        c.BridgeStateChanged += OnBridgeStateChanged;
    }

    private void DetachClientEvents(IClaudeClient c)
    {
        c.CliStateReceived -= OnCliStateReceived;
        c.ConversationReset -= OnConversationReset;
        c.ModelsReceived -= OnModelsReceived;
        c.AssistantMessageReceived -= OnAssistantMessage;
        c.UserMessageReceived -= OnUserMessage;
        c.PromptLifecycleChanged -= OnPromptLifecycleChanged;
        c.ResultReceived -= OnResult;
        c.ToolPermissionRequested -= OnToolPermissionRequested;
        c.ToolPermissionCancelled -= OnToolPermissionCancelled;
        c.ToolPermissionResolved -= OnToolPermissionResolved;
        c.ActivityObserved -= OnActivityObserved;
        c.AssistantTextDelta -= OnAssistantTextDelta;
        c.AssistantThinkingDelta -= OnAssistantThinkingDelta;
        c.ToolProgressReceived -= OnToolProgress;
        c.SystemMessageReceived -= OnSystemMessage;
        c.SessionIdChanged -= OnSessionIdChanged;
        c.PermissionModeChanged -= OnPermissionModeChanged;
        c.Error -= OnClientError;
        c.ProcessStarted -= OnProcessStarted;
        c.ProcessExited -= OnProcessExited;
        c.HookCallbackRequested -= OnHookCallback;
        c.RateLimitReceived -= OnRateLimit;
        c.PromptSuggestionReceived -= OnPromptSuggestion;
        c.BridgeStateChanged -= OnBridgeStateChanged;
    }

    /// <summary>Publishes Remote Control state to the WebView banner.</summary>
    private void SendRemoteControl(string status, string url = null, string detail = null)
        => _bridge.Send(BridgeMessages.ToWebView.Chat.RemoteControl, new Contracts.RemoteControlNotification
        {
            Status = status,
            Url = url,
            Detail = detail,
        });

    /// <summary>PreToolUse/PostToolUse hooks (Edit/Write/[Multi]Edit/Read): autosave (save the target
    /// file if it's open dirty, so Claude sees live edits) plus post-edit diagnostics (baseline on
    /// PreToolUse, new-diagnostics check on PostToolUse, always on). async void because
    /// the diagnostics check awaits the Error List settling; the try/catch guarantees a response is
    /// always sent so our failure never blocks Claude's tool.</summary>
    private async void OnHookCallback(object sender, HookCallbackEventArgs e)
    {
        try
        {
            var filePath = (e.Input as JObject)?["tool_input"]?["file_path"]?.ToString();

            if (e.CallbackId == ClaudeClient.AutosaveHookId && AgentsOptions.Chat.Autosave)
            {
                if (!string.IsNullOrEmpty(filePath))
                {
                    // Await it: this hook exists to run BEFORE the tool, and answering {continue}
                    // while the save is still queued behind a busy UI thread would let Claude read
                    // the old file. Bounded like the diagnostics branch so a stalled UI thread
                    // can't hold the tool for the CLI's 60s hook timeout.
                    var save = IdeContextService.Instance.SaveIfDirtyAsync(filePath);
                    var saveTimedOut = await Task.WhenAny(save, Task.Delay(3000)) != save;
                    // await only the completed task: on timeout `save` is left running unobserved,
                    // which is fine: it swallows its own exceptions.
                    var saved = !saveTimedOut && await save;
                    if (!saved)
                    {
                        // Say so rather than let Claude treat a stale read as current.
                        _log.Warn($"[chat] autosave failed for {filePath}; Claude was told the file may be stale");
                        _client?.RespondToHookCallback(e.RequestId, new
                        {
                            @continue = true,
                            hookSpecificOutput = new
                            {
                                hookEventName = "PreToolUse",
                                additionalContext =
                                    $"The editor has unsaved changes for {filePath} that could not be written to disk" +
                                    (saveTimedOut ? " (the save timed out)" : "") +
                                    ". What you read from disk may not match what the user sees; " +
                                    "use mcp__vs__document_read_buffer for the editor's version.",
                            },
                        });
                        return;
                    }
                }
            }
            else if (e.CallbackId == ClaudeClient.DiagBaselineHookId && AgentsOptions.Chat.PostEditDiagnostics)
            {
                if (!string.IsNullOrEmpty(filePath)) { IdeDiagnosticsTracker.Instance.CaptureBaseline(e.ToolUseId, filePath); }
            }
            else if (e.CallbackId == ClaudeClient.DiagCheckHookId && AgentsOptions.Chat.PostEditDiagnostics)
            {
                if (!string.IsNullOrEmpty(filePath))
                {
                    // Bound our own work: if the diagnostics read wedges (e.g. a main-thread stall),
                    // don't leave Claude waiting on the CLI's 60s hook timeout: respond {continue}
                    // and drop the feedback. The inner wait is already ≤1.5s, so 3s only trips on a hang.
                    var work = DiagnosticsContextAsync(e.ToolUseId, filePath);
                    // await the completed task (not .Result) to avoid a sync-wait deadlock (VSTHRD002).
                    // If this times out, `work` is left running unobserved; that's fine: it only wraps
                    // IsFileVisible + ReadFileDiagnosticsAsync, and the latter already swallows its own
                    // exceptions, so there's no unobserved-exception fallout from abandoning it here.
                    var timedOut = await Task.WhenAny(work, Task.Delay(3000)) != work;
                    var ctx = timedOut ? null : await work;
                    if (timedOut) { _log.Debug(() => $"[diag] check timed out (3s) for {filePath}: feedback dropped"); }
                    if (!string.IsNullOrEmpty(ctx))
                    {
                        _client?.RespondToHookCallback(e.RequestId, new
                        {
                            @continue = true,
                            hookSpecificOutput = new { hookEventName = "PostToolUse", additionalContext = ctx },
                        });
                        return;
                    }
                }
            }
            else if (e.CallbackId == ClaudeClient.ChangesPreHookId && AgentsOptions.Chat.TrackChanges)
            {
                var edit = HookEdit.TryParse(e.Input, e.ToolUseId);
                if (edit is not null && _changes is not null)
                {
                    // The CLI runs the tool once every hook has answered, so any copy of the file has
                    // to be taken before this returns. Bounded like the others: the save inside goes
                    // through the UI thread, and a stall must not hold the tool for the CLI's own
                    // hook timeout.
                    using var letGo = new System.Threading.CancellationTokenSource();
                    var work = _changes.OnPreEditAsync(edit, letGo.Token);
                    await Task.WhenAny(work, Task.Delay(4000));
                    // The answer below lets the edit go: a copy that finishes after it holds the edit.
                    letGo.Cancel();
                }
            }
            else if (e.CallbackId == ClaudeClient.ChangesHookId && AgentsOptions.Chat.TrackChanges)
            {
                var edit = HookEdit.TryParse(e.Input, e.ToolUseId);
                // Not awaited: the file's row can wait for the CLI to write its record; Claude must not.
                if (edit is not null && _changes is not null) { _ = _changes.OnPostEditAsync(edit); }
            }
            else if (e.CallbackId == ClaudeClient.BashBeginHookId && TracksCommands)
            {
                var call = HookBash.TryParse(e.Input, e.ToolUseId);
                if (call is not null && _changes is not null)
                {
                    _changes.StartTracking();
                    // The CLI runs the command once every hook has answered, so the picture of the working
                    // tree is taken first. Bounded, well inside the CLI's own hook timeout: a repository too
                    // big to photograph in this time runs its commands with no "before" rather than not at all.
                    using var letGo = new System.Threading.CancellationTokenSource();
                    var work = _changes.OnBashBeginAsync(call, letGo.Token);
                    await Task.WhenAny(work, Task.Delay(30000));
                    // The answer below lets the command go: a picture that finishes after it holds its writes.
                    letGo.Cancel();
                }
            }
            else if (e.CallbackId == ClaudeClient.BashEndHookId && TracksCommands)
            {
                var call = HookBash.TryParse(e.Input, e.ToolUseId);
                // Not awaited: the files can be listed after Claude has gone on.
                if (call is not null && _changes is not null) { _ = _changes.OnBashEndAsync(call); }
            }
            _client?.RespondToHookCallback(e.RequestId, new { @continue = true });
        }
        catch (Exception ex)
        {
            _log.LogException("ChatPaneControl.OnHookCallback", ex);
            _client?.RespondToHookCallback(e.RequestId, new { @continue = true });
        }
    }

    /// <summary>Whether files changed by a shell command are followed: the Changes list is on, and so is
    /// its own switch for commands.</summary>
    private static bool TracksCommands => AgentsOptions.Chat.TrackChanges && AgentsOptions.Chat.TrackBashChanges;

    /// <summary>Saves the file's unsaved editor changes before the Changes list copies it, so the copy
    /// is what Claude is about to change and not an older file on disk. Bounded: the save goes through
    /// the UI thread, and the CLI is waiting on the hook that called this.</summary>
    private static async Task SaveBeforeCopyAsync(string path)
    {
        if (!AgentsOptions.Chat.Autosave) { return; }
        var save = IdeContextService.Instance.SaveIfDirtyAsync(path);
        await Task.WhenAny(save, Task.Delay(3000)).ConfigureAwait(false);
    }

    /// <summary>The list changed: tell the WebView, but not once per row. A turn that edits ten files
    /// raises ten of these within a second, and the panel wants the last word, not ten.</summary>
    private void OnChangesChanged()
    {
        if (_disposed) { return; }
        (_changesPush ??= new System.Threading.Timer(_ => PushChangedFiles(), null, System.Threading.Timeout.Infinite, System.Threading.Timeout.Infinite))
            .Change(150, System.Threading.Timeout.Infinite);
    }

    private void PushChangedFiles()
    {
        try
        {
            Dispatcher.BeginInvoke(new Action(() =>
            {
                if (_disposed || _changes is null) { return; }
                _bridge?.Send(BridgeMessages.ToWebView.ChangedFiles.Updated, Core.Changes.ChangedFilesMapper.Build(_changes.Set, _changes.CommandsNote, Ide.Changes.MultiDiffReviewer.IsAvailable));
            }));
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.Threading.Tasks.TaskCanceledException)
        {
            // The dispatcher is shutting down with VS: nobody is left to tell.
            _log.Debug(() => $"[changes] push dropped: {ex.Message}");
        }
    }

    /// <summary>The post-edit diagnostics work (visibility probe + new-diagnostics diff), as one
    /// awaitable so OnHookCallback can race it against a timeout.</summary>
    private async Task<string> DiagnosticsContextAsync(string toolUseId, string filePath)
    {
        var visible = await IdeContextService.Instance.IsFileVisible(filePath);
        return await IdeDiagnosticsTracker.Instance.FindNewDiagnosticsAsync(toolUseId, filePath, visible);
    }

    // The CLI's startup state (initialize + get_settings, gathered by ClaudeClient.StartupAsync
    // WITHOUT a user turn: system/init only arrives on the first turn, too late to enable the
    // toolbar). Fired on every startup (open + respawn).
    // Its own message, not ui_init: this lands seconds after the pane opens, and the config the
    // WebView needs to render its first history cannot wait for it.
    private void OnCliStateReceived(object sender, CliStateReceivedEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // The new process may or may not have re-attached the remote session, and won't say
            // which: reset rather than show a URL that may be dead.
            SendRemoteControl("disconnected");
            _bridge.Send(BridgeMessages.ToWebView.Cli.State, new Contracts.CliStateNotification
            {
                CliState = new Contracts.CliStateDto
                {
                    // Empty model → the webview shows "Default"; get_settings usually fills it in.
                    Model = e.Model ?? "",
                    // What the CLI reported at this startup, so a respawn can't stale it. Later
                    // changes come on system/status (OnPermissionModeChanged).
                    PermissionMode = e.PermissionMode ?? "default",
                    EffortLevel = Enum.TryParse<Contracts.EffortLevelDto>(e.EffortLevel, ignoreCase: true, out var lvl) ? lvl : (Contracts.EffortLevelDto?)null,
                    AlwaysThinkingEnabled = e.AlwaysThinkingEnabled,
                    SwitchModelsOnFlag = e.SwitchModelsOnFlag,
                    Ultracode = e.Ultracode,
                    BypassPermissionsDisabled = e.BypassPermissionsDisabled,
                    FastModeState = e.FastModeState,
                    RemoteControlAtStartup = e.RemoteControlAtStartup,
                    RemoteControlAvailable = e.RemoteControlAvailable,
                    SpinnerVerbsConfig = e.SpinnerVerbs == null ? null : new Contracts.SpinnerVerbsConfigDto
                    {
                        Mode = e.SpinnerVerbs.Mode,
                        Verbs = e.SpinnerVerbs.Verbs,
                    },
                },
            });
            // After the reset above: this process has no bridge yet, and the user asked for one in
            // every new session (remoteControlAtStartup).
            if (e.StartRemoteControl) { _ = _handler?.SetRemoteControlAsync(true, true); }
        });

    private bool _catalogPublished;

    // The `initialize` catalogue: models (available + disabled) and the rich
    // slash commands, projected to the fields the webview uses (the CLI ships extras).
    private void OnModelsReceived(object sender, ModelsReceivedEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // Publish the model catalogue only on the first init (fresh pane, no --resume).
            // A --resume init answers with a different catalogue (CLI 2.1.282 drops "opus[1m]"),
            // so a later init must not replace the first one.
            // Slash commands are re-published every time (they don't dirty).
            if (!_catalogPublished)
            {
                _catalogPublished = true;
                _bridge.Send(BridgeMessages.ToWebView.Chat.Models, new Contracts.ModelsNotification
                {
                    Models = [.. ProjectModels(e.Models, disabled: false), .. ProjectModels(e.UnavailableModels, disabled: true)],
                });
            }
            // Count, not null: the parse flattens "absent" to an empty list, and publishing that
            // would wipe the commands the WebView already has.
            if (e.Commands?.Count > 0)
            {
                _bridge.Send(BridgeMessages.ToWebView.Chat.SlashCommands, new Contracts.SlashCommandsNotification { Commands = ProjectCommands(e.Commands) });
            }
        });

    private static Contracts.SlashCommandDto[] ProjectCommands(IReadOnlyList<SlashCommand> commands)
        => [.. commands.Select(c => new Contracts.SlashCommandDto
            {
                Name = c.Name,
                Description = c.Description,
                ArgumentHint = c.ArgumentHint,
                Aliases = c.Aliases,
            })];

    /// <summary>Client catalogue → WebView DTO. `disabled` is ours, not the CLI's: it records which
    /// of the two arrays the row came from (models vs unavailable_models).</summary>
    private static IEnumerable<Contracts.ModelInfoDto> ProjectModels(IReadOnlyList<ModelInfo> models, bool disabled)
        => models == null
            ? []
            : models.Select(m => new Contracts.ModelInfoDto
            {
                Value = m.Value,
                ResolvedModel = m.ResolvedModel,
                DisplayName = m.DisplayName,
                Description = m.Description,
                SupportsEffort = m.SupportsEffort,
                SupportedEffortLevels = m.SupportedEffortLevels,
                SupportsFastMode = m.SupportsFastMode,
                SupportsAdaptiveThinking = m.SupportsAdaptiveThinking,
                SupportsAutoMode = m.SupportsAutoMode,
                Overflow = m.Overflow,
                Disabled = disabled,
            });

    private void OnAssistantMessage(object sender, AssistantMessageEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // Do NOT push the reply's `model` to the selector: sub-agents run on a different
            // model and would flip the selection. The selector reflects only the user's explicit
            // choice (set_model) plus init/history.
            // Logged and nothing else for now: this frame is a failure wearing an answer's clothes
            // (the CLI puts the error in the TEXT of a synthetic assistant), and the double
            // rendering that follows is its own change. Warn, not Debug: the turn did not happen,
            // and "why did it answer with an error message" deserves a line at the default level.
            if (!string.IsNullOrEmpty(e.Error))
            {
                _log.Warn($"[chat] assistant frame reports an API failure: {e.Error}");
            }
            // Evict BEFORE emitting: this message replaces those, so dropping them first keeps the
            // replacement from appearing under the text it supersedes.
            if (e.Supersedes is { Length: > 0 })
            {
                _log.Debug(() => $"[chat] assistant supersedes {e.Supersedes.Length} message(s)");
                _bridge.Send(BridgeMessages.ToWebView.Chat.EvictMessages,
                             new Contracts.EvictMessagesNotification { Uuids = e.Supersedes });
            }
            ContentBlockTranslator.EmitAssistant(e.Content,
                                                 (t, d) => _bridge.Send(t, d),
                                                 e.ParentToolUseId,
                                                 e.Usage,
                                                 timestamp: e.Timestamp,
                                                 uuid: e.Uuid,
                                                 error: e.Error);
        });

    private void OnUserMessage(object sender, UserMessageEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // CLI meta entries (local-command-caveat etc.) are model-only:
            // never surface them in the chat UI.
            if (e.IsMeta) { return; }
            var previewLines = AgentsOptions.Chat.PreviewLines;
            // A Bash call run in the background names its task and its output file here, and
            // nowhere else until the task ends. A sub-agent's calls come through too.
            if (e.ToolUseResult?.Val("backgroundTaskId", (string)null) is { Length: > 0 } bgTask
                && e.ToolUseResult.Val("backgroundOutputPath", (string)null) is { Length: > 0 } bgPath)
            {
                _taskOutputPaths[bgTask] = bgPath;
            }
            var agentId = e.ToolUseResult?["agentId"]?.Value<string>();
            ContentBlockTranslator.EmitUser(e.Content,
                                            previewLines,
                                            (t, d) => _bridge.Send(t, d),
                                            e.ParentToolUseId,
                                            e.Uuid,
                                            agentId,
                                            timestamp: e.Timestamp,
                                            extras: ToolResultExtras.FromToolUseResult(e.ToolUseResult));
        });

    /// <summary>Only the states that end a prompt without running it are passed on: a prompt that
    /// is read announces itself with its replay, which also says where.</summary>
    private void OnPromptLifecycleChanged(object sender, PromptLifecycleEventArgs e)
    {
        if (!PromptQueue.IsGone(e.State)) { return; }
        Dispatcher.Invoke(() =>
        {
            _log.Debug(() => $"[chat] prompt {e.Uuid} {e.State}");
            _bridge.Send(BridgeMessages.ToWebView.Chat.PromptsGone, new Contracts.PromptsGoneNotification { Uuids = [e.Uuid] });
        });
    }

    private void OnResult(object sender, ResultEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            TurnInFlight = false;
            // NOTE: do NOT clear active sub-agents here. `result` ends the main turn, but
            // background agents (run_in_background / async) outlive it and keep running:
            // clearing here would hide the chip while they still work. Each agent sends its
            // own task_notification (→ subagent_ended) when it actually finishes.
            // Any pending "needs input" bar is stale now the turn ended.
            PaneAttentionService.Clear(Entry);
            // Notify "finished" only when no background agents are still running: an async agent
            // makes the main turn's `result` arrive early; the real end comes with the later `result`
            // once background_tasks_changed has emptied.
            if (!HasBackgroundTasks) { PaneAttentionService.NotifyFinished(Pane, Entry); }
            _bridge.Send(BridgeMessages.ToWebView.Chat.ExchangeEnded, new Contracts.ExchangeEndedNotification
            {
                CostUsd = e.TotalCostUsd ?? 0,
                DurationMs = e.DurationMs,
                IsError = e.IsError,
                Usage = ContentBlockTranslator.ToUsageDto(e.Usage),
                SessionTokens = ClaudeClient.ParseSessionTokens(e.ModelUsage),
                ErrorText = e.ErrorText ?? "",
                // terminal_reason is the finer cause when present; the subtype always identifies
                // the failure family, so it's the fallback rather than nothing.
                ErrorKind = !string.IsNullOrEmpty(e.TerminalReason) ? e.TerminalReason : e.Subtype ?? "",
            });
            // The turn moved this profile's plan usage; the status bar re-reads it from this pane's process.
            Core.Usage.UsageStatusService.Instance.OnTurnEnded(Entry);
            MaybeGenerateTitle();
            // Refresh the toolbar title from disk: catches the ai-title once written
            // and any later refinement. The scan returns custom-title first, so a
            // manual rename is never overwritten.
            RefreshTitleOnTurnEnd();
        });

    /// <summary>Re-read the title off the UI thread at turn end and push it to the
    /// toolbar. Skipped while the user is editing the title (the toolbar owns that).</summary>
    private void RefreshTitleOnTurnEnd()
    {
        var sid = _client?.SessionId;
        if (string.IsNullOrEmpty(sid)) { return; }
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            var title = await Task.Run(() => Sessions.ScanTitle(sid));
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (!string.IsNullOrWhiteSpace(title) && _client?.SessionId == sid) { SetSessionTitle(title); }
        }).FileAndForget(nameof(ChatPaneControl));
    }

    // Auto-title the session after its first exchange: ask the CLI for a short
    // title from the first prompt and save it as the AI title. Done
    // once per session and only while the CLI is alive (the only time we can ask);
    // SetAiTitle no-ops if the user already set a custom title. The session list
    // (WPF) picks it up from disk next time it loads: no live refresh needed.
    private void MaybeGenerateTitle()
    {
        var client = _client;
        var sid = client?.SessionId;
        if (string.IsNullOrEmpty(sid) || sid == _titledSessionId) { return; }
        _titledSessionId = sid;

        // The pane's directory: it outlives a client swap, and unlike the client's it does not
        // follow the CLI process when a Bash call `cd`s elsewhere: the transcript stays where
        // the session was launched.
        var sessions = new SessionManager(PaneClaudePaths, Entry.WorkingDirectory, _log);
        // Skip the CLI round-trip entirely if the session already has a title
        // (resumed session, or generated on a previous run).
        if (sessions.HasTitle(sid)) { return; }

        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            var prompts = sessions.ReadUserPrompts(sid);
            // ReadUserPrompts is newest-first, so the first prompt is the last entry.
            var firstPrompt = prompts.Count > 0 ? prompts[prompts.Count - 1] : null;
            if (string.IsNullOrWhiteSpace(firstPrompt)) { return; }

            var title = await client.GenerateSessionTitleAsync(firstPrompt, persist: false);
            if (!string.IsNullOrWhiteSpace(title))
            {
                // SetAiTitle no-ops (returns true) if a title already exists, e.g. the user
                // renamed the session while generation was in flight. Don't overwrite the toolbar
                // in that case: read back what actually stuck.
                var wasNoOp = sessions.SetAiTitle(sid, title);
                var effective = wasNoOp ? sessions.ScanTitle(sid) : title;

                // Push it to this pane's toolbar now. The turn-end RefreshTitleOnTurnEnd already
                // ran and found nothing: the title is only written here, and asynchronously, so
                // without this a brand-new session shows no title until it is reopened. Guarded on
                // the session id so a client swap mid-generation cannot mistitle the new session.
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (_client?.SessionId == sid && !string.IsNullOrWhiteSpace(effective))
                {
                    SetSessionTitle(effective);
                }
            }
        }).FileAndForget(nameof(ChatPaneControl));
    }

    private void OnToolPermissionRequested(object sender, ToolPermissionRequestEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // Build a synthetic tool_use block so ContentBlockTranslator logic (startLine/endLine) can reuse it.
            var synthetic = new JArray(new JObject
            {
                ["type"] = "tool_use",
                ["id"] = e.ToolUseId,
                ["name"] = e.ToolName,
                ["input"] = e.Input ?? [],
            });
            // needsPermission: true → the WebView raises the permission banner (normal tool_use leaves it false).
            // Pass the CLI's permission_suggestions so the banner can offer "allow … for this session".
            ContentBlockTranslator.EmitAssistant(synthetic,
                                                 (t, d) => _bridge.Send(t, d),
                                                 needsPermission: true,
                                                 permissionSuggestions: e.PermissionSuggestions);
            // Draw the user's attention: this pane is blocked waiting for their answer.
            PaneAttentionService.NotifyInput(Pane, Entry);
            AwaitingPermission = _client?.HasPendingToolPermission == true;
        });

    // The CLI cancelled a pending can_use_tool (interrupt / superseded turn) → tell the WebView
    // to dismiss the banner for that tool_use, else it hangs waiting for an answer that won't come.
    private void OnToolPermissionCancelled(object sender, ToolPermissionCancelledEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            _bridge.Send(BridgeMessages.ToWebView.Chat.ToolPermissionCancel,
                new Contracts.ToolPermissionCancelNotification { ToolUseId = e.ToolUseId });
            AwaitingPermission = _client?.HasPendingToolPermission == true;
        });

    // Recomputed, not cleared: another permission may still be pending.
    private void OnToolPermissionResolved(object sender, string toolUseId)
        => Dispatcher.Invoke(() => AwaitingPermission = _client?.HasPendingToolPermission == true);

    // BeginInvoke, not Invoke like the rest: these three fire once per streamed token, and a
    // synchronous marshal parks the NDJSON reader until the UI thread answers, under a build that
    // backs up into claude.exe's pipe. Order still holds: one reader thread, one dispatcher queue,
    // same priority.
    private void OnAssistantTextDelta(object sender, AssistantTextDeltaEventArgs e)
        => Dispatcher.BeginInvoke(new Action(()
            => _bridge?.Send(BridgeMessages.ToWebView.Chat.AssistantTextDelta, new Contracts.AssistantTextDeltaNotification
            {
                Text = e.Delta,
                Index = e.Index,
                ParentToolUseId = e.ParentToolUseId,
            })));

    private void OnAssistantThinkingDelta(object sender, AssistantThinkingDeltaEventArgs e)
        => Dispatcher.BeginInvoke(new Action(()
            => _bridge?.Send(BridgeMessages.ToWebView.Chat.ThinkingDelta, new Contracts.ThinkingDeltaNotification
            {
                Uuid = "",                      // stream deltas have no message uuid yet; keyed by parentToolUseId
                Text = e.Delta,
                EstimatedTokens = e.EstimatedTokens,
                ParentToolUseId = e.ParentToolUseId,
            })));

    private void OnToolProgress(object sender, ToolProgressEventArgs e)
        => Dispatcher.BeginInvoke(new Action(()
            => _bridge?.Send(BridgeMessages.ToWebView.Chat.ToolProgress, new Contracts.ToolProgressNotification
            {
                ToolUseId = e.ToolUseId,
                ToolName = e.ToolName,
                ElapsedSeconds = e.ElapsedSeconds,
                ParentToolUseId = e.ParentToolUseId,
            })));

    private void OnSystemMessage(object sender, JObject obj)
        => Dispatcher.Invoke(() =>
        {
            var subtype = obj.Val("subtype", "");
            if (subtype == ClientMessages.SystemSubtype.Status)
            {
                var status = obj.Val("status", "") ?? "";

                // `status` has two emitters in the CLI, and only one of them is a turn. The other
                // echoes a permission-mode change: it carries `permissionMode` and a null status,
                // and arrives on a pane that may be doing nothing at all. Opening a turn on it
                // would hold the machine awake until the watchdog, with `powercfg` claiming a turn
                // that never ran. `setSDKStatus` never sends that field, so its presence is the
                // discriminator; a null status alone is not, since it also closes a compaction.
                if (obj["permissionMode"] == null) { TurnInFlight = true; }


                // Compaction produces no output, so a healthy one would read as a wedged CLI.
                if (Entry != null) { Core.Power.KeepAwakeService.Instance.RelaxWatchdog(Entry.SeqNo, status == "compacting"); }

                // Forward the raw work status ("compacting" at start, null→"" at end). The WebView
                // maps known values to a spinner label; unknown ones fall back to the generic one.
                _bridge.Send(BridgeMessages.ToWebView.Chat.Status, new Contracts.StatusNotification
                {
                    Status = status,
                    // Present when this status closes a compaction; "failed" is the only case the
                    // UI surfaces (a silent failure would leave the user with a stale spinner).
                    CompactResult = obj.Val("compact_result", "") ?? "",
                    CompactError = obj.Val("compact_error", "") ?? "",
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.CompactBoundary)
            {
                // The LIVE wire uses snake_case (compact_metadata/trigger/pre_tokens); the .jsonl
                // persists the same as camelCase (compactMetadata/preTokens; see SessionManager.History).
                // Read the live snake_case names here, else trigger/tokens fall back to auto/0.
                var meta = obj["compact_metadata"] as JObject;
                _bridge.Send(BridgeMessages.ToWebView.Chat.Compacted, new Contracts.CompactedNotification
                {
                    Uuid = obj.Val("uuid", ""),
                    Trigger = meta?.Val("trigger") ?? "auto",
                    PreTokens = meta?.Val("pre_tokens", 0) ?? 0,
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.TaskStarted)
            {
                var taskType = obj.Val("task_type", (string)null);
                // Every type: background_tasks_changed names a task without the tool call that
                // launched it, and a background shell's command is read from that call.
                var startedId = obj.Val("task_id", "");
                var startedTool = obj.Val("tool_use_id", (string)null);
                if (!string.IsNullOrEmpty(startedId) && !string.IsNullOrEmpty(startedTool))
                {
                    _taskToolUseIds[startedId] = startedTool;
                    // background_tasks_changed usually arrives first, so the list already went
                    // out without this call: send it again, now that the command can be found.
                    var late = Array.Find(_backgroundTasks, t => t.TaskId == startedId && string.IsNullOrEmpty(t.ToolUseId));
                    if (late is not null)
                    {
                        late.ToolUseId = startedTool;
                        SendBackgroundTasks();
                    }
                }
                // Only local_agent tasks appear as sub-agent chips; other task types have no pane of
                // their own to open.
                if (taskType != "local_agent") { return; }
                _bridge.Send(BridgeMessages.ToWebView.Chat.SubagentStarted, new Contracts.SubagentStartedNotification
                {
                    TaskId = obj.Val("task_id", ""),
                    Description = obj.Val("description", ""),
                    TaskType = taskType,
                    ToolUseId = obj.Val("tool_use_id", (string)null),
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.TaskProgress)
            {
                var usage = obj["usage"] as JObject;
                _bridge.Send(BridgeMessages.ToWebView.Chat.SubagentProgress, new Contracts.SubagentProgressNotification
                {
                    TaskId = obj.Val("task_id", ""),
                    Description = obj.Val("description", ""),
                    LastToolName = obj.Val("last_tool_name", (string)null),
                    Summary = obj.Val("summary", (string)null),
                    ToolUseId = obj.Val("tool_use_id", (string)null),
                    Usage = new Contracts.SubagentUsageDto
                    {
                        TotalTokens = usage?.Val("total_tokens", 0) ?? 0,
                        ToolUses = usage?.Val("tool_uses", 0) ?? 0,
                        DurationMs = usage?.Val("duration_ms", 0L) ?? 0L,
                    },
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.TaskUpdated)
            {
                // A patch on a task the chip is already showing: backgrounding does not start a
                // new one. Only what the chip renders is forwarded; the rest of the patch
                // (end_time, total_paused_ms, error) has nowhere to go yet.
                //
                // Sent whether or not either is present: a patch about a task we never saw start
                // is dropped on the other side, which is cheaper than reasoning about it here.
                var patch = obj["patch"] as JObject;
                // A task can end with this patch alone, no task_notification to drop its entry.
                if (patch?.Val("status", (string)null) is "completed" or "failed" or "killed" or "stopped")
                {
                    _taskToolUseIds.Remove(obj.Val("task_id", ""));
                }
                _bridge.Send(BridgeMessages.ToWebView.Chat.SubagentUpdated, new Contracts.SubagentUpdatedNotification
                {
                    TaskId = obj.Val("task_id", ""),
                    Status = patch?.Val("status", (string)null),
                    Description = patch?.Val("description", (string)null),
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.TaskNotification)
            {
                _taskToolUseIds.Remove(obj.Val("task_id", ""));
                if (obj.Val("output_file", (string)null) is { Length: > 0 } outputFile)
                {
                    _taskOutputPaths[obj.Val("task_id", "")] = outputFile;
                }
                _bridge.Send(BridgeMessages.ToWebView.Chat.SubagentEnded, new Contracts.SubagentEndedNotification
                {
                    TaskId = obj.Val("task_id", ""),
                    Status = obj.Val("status", "completed"),
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.CommandsChanged)
            {
                // Runtime refresh of the slash-command list (e.g. a new .md command file appears,
                // a plugin toggles). Same shape as the `initialize` catalogue: re-publish over the
                // same bridge channel; the WebView replaces its list.
                if (obj["commands"] is JArray commands)
                {
                    _bridge.Send(BridgeMessages.ToWebView.Chat.SlashCommands,
                        new Contracts.SlashCommandsNotification { Commands = ProjectCommands(ClaudeClient.ParseCommands(commands)) });
                }
            }
            else if (subtype == ClientMessages.SystemSubtype.ThinkingTokens)
            {
                // Authoritative cumulative thinking-token estimate; the WebView prefers this over delta accumulation.
                _bridge.Send(BridgeMessages.ToWebView.Chat.ThinkingDelta, new Contracts.ThinkingDeltaNotification
                {
                    Uuid = "",
                    Text = "",
                    EstimatedTokens = obj.Val("estimated_tokens", -1),
                    ParentToolUseId = obj.Val("parent_tool_use_id"),
                });
            }
            else if (subtype == ClientMessages.SystemSubtype.ModelRefusalFallback)
            {
                // The refused partial was already delivered to us and is now retracted: drop it,
                // else the user goes on reading (and replying to) text the model never saw. Warn,
                // not Debug: text disappears from the chat under the user's eyes, so "the chat lost
                // a piece" needs an answer that is there without turning the log level up first.
                var uuids = (obj["retracted_message_uuids"] as JArray)?
                    .Select(t => t?.ToString())
                    .Where(s => !string.IsNullOrEmpty(s))
                    .Distinct(StringComparer.Ordinal)
                    .ToArray() ?? [];
                _log.Warn($"[chat] model_refusal_fallback {obj.Val("original_model")} → " +
                          $"{obj.Val("fallback_model")}, retracting {uuids.Length} message(s)");
                if (uuids.Length > 0)
                {
                    _bridge.Send(BridgeMessages.ToWebView.Chat.EvictMessages,
                                 new Contracts.EvictMessagesNotification { Uuids = uuids });
                }
                // The selector still shows the model the user picked, while the CLI is answering
                // with another one: the same kind of lie as a permission mode that reads "Plan"
                // over a session running in bypass. The client has already followed the switch
                // (HandleSystem), so this is the same echo the model picker does after an ack:
                // same message, same listener, nothing new on the wire.
                _bridge.Send(BridgeMessages.ToWebView.Cli.ModelChanged,
                             new Contracts.ModelChangedNotification { Model = _client?.Model });
            }
            else if (subtype == ClientMessages.SystemSubtype.BackgroundTasksChanged)
            {
                // Authoritative active-agent list. Track whether any are running so a `result` that
                // ends the MAIN turn (while async agents outlive it) doesn't fire a premature
                // "finished": we notify only when this is empty (updates on finish AND on cancel).
                var tasks = obj["tasks"] as JArray;
                HasBackgroundTasks = tasks != null && tasks.Count > 0;

                // task_updated's is_backgrounded covers only a foreground task being pushed down,
                // and the agents the CLI launches asynchronously never make that transition: they
                // are background from birth. This list has them from the first moment.
                _backgroundTasks = tasks?.OfType<JObject>()
                                        .Select(t => new Contracts.BackgroundTaskDto
                                        {
                                            TaskId = t.Val("task_id", ""),
                                            TaskType = t.Val("task_type", ""),
                                            Description = t.Val("description", ""),
                                            StartTime = t.Val("start_time", 0L),
                                            ToolUseId = _taskToolUseIds.TryGetValue(t.Val("task_id", ""), out var tu) ? tu : null,
                                        })
                                        .Where(t => !string.IsNullOrEmpty(t.TaskId))
                                        .ToArray() ?? [];
                SendBackgroundTasks();
            }
            else if (subtype == ClientMessages.SystemSubtype.Informational)
            {
                // A CLI advisory: hook feedback (a UserPromptSubmit block reason), session notes
                // ("Session resumed"), a saved model this version no longer knows… Session scope →
                // the top stack. Levels follow the SDK's own rendering intent (SDKInformationalMessage):
                //   info       → transcript-only in the CLI's TUI; we skip it rather than nag
                //   notice     → "inactive gray"      → info, auto-dismissing
                //   suggestion → "more prominent"     → warning, auto-dismissing
                //   warning    → "more prominent"     → warning, stays until dismissed
                // prevent_continuation means the turn STOPPED here (a Stop hook denied it): always a
                // sticky warning, whatever the level says.
                var content = obj.Val("content", "");
                var level = obj.Val("level", "info");
                var halted = obj.Val("prevent_continuation", false);
                if (!string.IsNullOrWhiteSpace(content) && (halted || level != "info"))
                {
                    var prominent = halted || level == "warning" || level == "suggestion";
                    _bridge.Send(BridgeMessages.ToWebView.Chat.Notice, new Contracts.NoticeNotification
                    {
                        // Dedup per tool when the CLI says so (it reuses tool_use_id for progress
                        // updates of the same tool), else per message text.
                        Key = "informational:" + (obj.Val("tool_use_id", "") is { Length: > 0 } tid
                            ? tid
                            : content.GetHashCode().ToString("x")),
                        Severity = prominent
                            ? Contracts.NoticeVariantDto.Warning
                            : Contracts.NoticeVariantDto.Info,
                        Message = content,
                        Position = Contracts.NoticePositionDto.Top,
                        // A halted turn or an explicit warning stays up; a suggestion/notice fades.
                        Sticky = halted || level == "warning",
                    });
                }
            }
            else if (subtype == ClientMessages.SystemSubtype.LocalCommand)
            {
                // A slash command's local output arrives as a system record; forward the raw
                // <local-command-stdout>/-stderr envelope as a UserText so the WebView parses it into
                // a slash-result pill (parseLocalCommandOutput). Empty output → the WebView renders nothing.
                var content = obj.Val("content", "");
                if (content.IndexOf("<local-command-std", System.StringComparison.Ordinal) >= 0)
                {
                    _bridge.Send(BridgeMessages.ToWebView.Chat.UserText, new Contracts.UserTextNotification
                    {
                        Text = content,
                        Uuid = obj.Val("uuid", ""),
                        Timestamp = obj.ValTimestampMs("timestamp"),
                    });
                }
            }
        });

    private void OnPromptSuggestion(object sender, string suggestion)
        => Dispatcher.Invoke(() => _bridge.Send(BridgeMessages.ToWebView.Chat.PromptSuggestion,
                                                new Contracts.PromptSuggestionNotification { Suggestion = suggestion }));

    // Map rate_limit_info to a banner: "allowed" clears it, else a message.
    // Webview de-dupes by `key`.
    private void OnRateLimit(object sender, RateLimitEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            var info = e.Info;
            // Ahead of the banner logic's early return: an "allowed" event still carries figures the status bar shows.
            Core.Usage.UsageStatusService.Instance.OnRateLimit(Entry, info);
            var status = info?.Status ?? "";
            var type = info?.RateLimitType ?? "";
            var key = status + ":" + type;
            if (status == "allowed" || string.IsNullOrEmpty(status))
            {
                // Empty message = clear the banner (the WebView keys off falsy message).
                _bridge.Send(BridgeMessages.ToWebView.Chat.RateLimit, new Contracts.RateLimitNotification { Key = key, Message = "" });
                return;
            }
            _bridge.Send(BridgeMessages.ToWebView.Chat.RateLimit, new Contracts.RateLimitNotification
            {
                Key = key,
                Severity = status == "rejected" ? Contracts.NoticeVariantDto.Error : Contracts.NoticeVariantDto.Warning,
                Message = FormatRateLimit(status, type, info?.Utilization, info?.ResetsAt),
            });
        });

    private static string FormatRateLimit(string status, string type, double? utilization, long? resetsAt)
    {
        var label = RateLimitLabel(type);
        var reset = resetsAt is null ? "" : $" · resets {RelativeReset(resetsAt.Value)}";
        if (status == "rejected") { return $"You've hit your {label}{reset}"; }
        return utilization is > 0 ? $"You've used {(int)(utilization.Value * 100)}% of your {label}{reset}" : $"Approaching {label}{reset}";
    }

    private static string RateLimitLabel(string type) => type switch
    {
        "five_hour" => "session limit",
        "seven_day" => "weekly limit",
        "seven_day_opus" => "weekly Opus limit",
        "seven_day_sonnet" => "weekly Sonnet limit",
        "overage" => "usage credit limit",
        _ => "usage limit",
    };

    // rate_limit_event ships resetsAt as Unix epoch seconds (verified on the wire), not an ISO string.
    private static string RelativeReset(long resetsAt)
    {
        var when = DateTimeOffset.FromUnixTimeSeconds(resetsAt);
        var mins = (when - DateTimeOffset.Now).TotalMinutes;
        if (mins < 1) { return "soon"; }
        if (mins < 60) { return $"in {(int)mins}m"; }
        var hours = mins / 60;
        return hours < 24 ? $"in {(int)hours}h" : $"in {(int)(hours / 24)}d";
    }

    private void OnBridgeStateChanged(object sender, BridgeStateEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // `reconnecting` is not a failure: the bridge is retrying.
            if (e.State != "failed") { return; }
            // A `failed` from a bridge we already replaced (turned off, then on again) must not
            // take down the live one. An event without an epoch is accepted, as VS Code does:
            // `ready` arrives before the response that carries it.
            if (e.BridgeEpoch is int epoch && epoch != _client?.BridgeEpoch) { return; }
            SendRemoteControl("disconnected", detail: e.Detail);
        });

    // When the CLI emits its init message with a (possibly new) session_id,
    // align the toolbar title with it (a resumed/forked session already has one;
    // a fresh one stays blank until its first turn generates an ai-title).
    private void OnSessionIdChanged(object sender, string id)
        => Dispatcher.Invoke(() =>
        {
            // Keep the entry's session current so the workspace snapshot (saved on solution close)
            // reflects a mid-life session change, not just the one from ProcessStarted. Entry is
            // never null (set-once via Init).
            Entry.ActiveSessionId = id;
            _changes?.EnsureSession(id);
            RefreshTitleFromDisk();
        });

    // Same channel the selector already listens on for the ack of its own change: from the
    // WebView's side there is no difference between "your change went through" and "the CLI
    // changed it without you".
    private void OnPermissionModeChanged(object sender, string mode)
        => Dispatcher.Invoke(() => _bridge?.Send(
            BridgeMessages.ToWebView.Cli.PermissionModeChanged,
            new Contracts.PermissionModeChangedNotification { Mode = mode }));

    // The CLI reset the conversation (/clear): empty the transcript now. The respawn's
    // StartupAsync re-seeds the UI (OnCliStateReceived); system/init updates the session id.
    private void OnConversationReset(object sender, string newConversationId)
        => Dispatcher.Invoke(() =>
        {
            _bridge?.Send(BridgeMessages.ToWebView.Chat.Cleared, null);
            SetSessionTitle(null);
            _changes?.BeginSession(null, resume: false);
        });

    /// <summary><para>
    /// A line the CLI wrote on stderr. It reaches the chat only if the process is gone:
    /// a CLI that is still running is warning, not failing, and rendering that as the red banner
    /// says the session broke when it didn't.
    /// </para>
    /// <para>
    /// Measured 2026-08-06 on an untrusted workspace: the CLI writes "Ignoring 1 permissions.allow
    /// entry … this workspace has not been trusted", carries on, and answers the turn normally,
    /// while we showed an error over a working chat. Node's own DeprecationWarnings came out the
    /// same way. VS Code reads the child's stderr into a 2KB diagnostic tail and never surfaces it
    /// (verified in the SDK's ProcessTransport), which is why the same warning is invisible there.
    /// </para>
    /// <para>
    /// Deliberately not a match on the message text: that would mean chasing the CLI's wording
    /// release by release. Whether the process survived is the CLI's own verdict on how bad the
    /// line was. Nothing is lost either way: every line is already logged as Warn by
    /// NdjsonTransport, and a process that dies raises its own banner through OnProcessExited.
    /// </para></summary>
    private void OnClientError(object sender, string msg)
    {
        if (_client?.IsRunning == true) { return; }
        Dispatcher.Invoke(() => _bridge.Send(BridgeMessages.ToWebView.Cli.Error, new Contracts.CliErrorNotification { Message = msg }));
    }

    private void OnProcessStarted(object sender, ProcessStartedEventArgs e)
        => Dispatcher.Invoke(() =>
        {
            // Workdir is fixed on the entry at creation; only the attached session changes here.
            // Track it so the History picker marks the live session with a ✓ (CLI sets it too).
            Entry.ActiveSessionId = e.SessionId;

            // Nothing the previous process was doing survives into this one, and the CLI announces
            // none of it at startup: the background-task signal only speaks when membership
            // CHANGES, so a leftover set would stand until the next task started. Also covers an
            // auto-restart, which reaches here without anyone having decided to respawn.
            AbandonTurnState();
            _taskToolUseIds.Clear();
            _taskOutputPaths.Clear();
            _backgroundTasks = [];
            SendBackgroundTasks();

            // The banner only needs the "process is back up" signal to clear its error: it reads
            // no payload, so send a bare notification.
            _bridge.Send(BridgeMessages.ToWebView.Cli.Started, null);
        });

    private void SendBackgroundTasks()
        => _bridge.Send(BridgeMessages.ToWebView.Chat.BackgroundTasks, new Contracts.BackgroundTasksNotification
        {
            TaskIds = [.. _backgroundTasks.Select(t => t.TaskId)],
            Tasks = _backgroundTasks,
        });

    private void OnProcessExited(object sender, ProcessExitedEventArgs e)
    {
        // Off the reader thread, not in the queued action below: during teardown that never runs.
        // Safe because the service locks its own state, unlike the activity properties.
        if (Entry != null) { Core.Power.KeepAwakeService.Instance.Forget(Entry.SeqNo); }

        // The CLI can exit during teardown when the dispatcher is gone, so `Invoke` would throw.
        // Use fire-and-forget `BeginInvoke` and swallow the exception.
        try
        {
            Dispatcher.BeginInvoke(new Action(() =>
            {
                // A process that dies WITHOUT respawning would otherwise leave the pane reading
                // as busy for its whole life.
                AbandonTurnState();

                _bridge?.Send(BridgeMessages.ToWebView.Cli.Exited, new Contracts.CliExitedNotification
                {
                    ExitCode = e.ExitCode,
                    Intentional = e.Intentional,
                });
            }));
        }
        catch (TaskCanceledException) { }
        catch (InvalidOperationException) { }
    }

    // Off the reader thread, no dispatcher hop: Signal only stamps a timestamp under the
    // service's own lock, and marshalling once per streamed token would queue work on the UI
    // thread for nothing.
    private void OnActivityObserved(object sender, EventArgs e)
    {
        if (Entry != null) { Core.Power.KeepAwakeService.Instance.Signal(Entry.SeqNo); }
    }

    /// <summary>Turns this pane's activity into its effects. UI thread only: the three axes are
    /// unlocked fields.</summary>
    private void ApplyActivityToPower()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        if (Entry == null) { return; }

        _log.Debug(() => $"[activity] turn={TurnInFlight} background={HasBackgroundTasks} permission={AwaitingPermission} working={IsWorking}");
        if (Entry.IsWorking != IsWorking)
        {
            Entry.IsWorking = IsWorking;
            RepushCaption();
        }

        Core.Power.KeepAwakeService.Instance.SetBusy(
            Entry.SeqNo,
            AgentsOptions.General.PreventSleepWhileRunning && IsWorking);
    }
}
