/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Core.Client;
using Corsinvest.VisualStudio.Agents.Helpers;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json.Linq;
using System;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Chat.Host;

/// <summary>WebViewMessageHandler: Cli-namespace message handlers (prompt, permissions, model/mode, stop).</summary>
internal sealed partial class WebViewMessageHandler
{
    private void HandleSendPrompt(JObject data, int? id)
    {
        // The WebView echoes the user bubble itself (stream-json doesn't
        // reflect the submitted message back); the host only forwards to the CLI.
        var p = data.ToObject<Contracts.SendPromptNotification>();
        log.Debug(() => $"[{BridgeMessages.FromWebView.Cli.SendPrompt}] text len={(p.Text ?? "").Length} sessionId={client.SessionId ?? "(none)"} running={client.IsRunning}");
        // attachments stays a raw JArray: BuildContentBlocks turns it into CLI blocks.
        var blocks = WebViewBridge.BuildContentBlocks(p.Text ?? "",
                                                     data["attachments"] as JArray,
                                                     BuildIdeContextBlock(p.Text ?? ""));
        client.SendPrompt(blocks, p.Uuid ?? "", p.Priority);
        // Claude is about to work, and may run a command: have the first picture of the tree ready for it.
        changes?.WarmUp();
    }

    /// <summary>The <c>&lt;ide_*&gt;</c> block sent ahead of the prompt. Composed here, not in the
    /// composer, so the selected code never crosses the bridge: the WebView only needs the file
    /// and the lines for its chip.
    /// <para>It goes in its own content block, never glued to the prompt.</para></summary>
    private string BuildIdeContextBlock(string text)
    {
        if (entry?.Options.SendSelection == false) { return ""; }
        // Same gate as the WebView's own (cv-prompt.ts), trimmed the way it trims: a slash command
        // carries no IDE context, and its bubble shows no chip to match.
        if (text.TrimStart().StartsWith("/")) { return ""; }
        var ctx = Ide.IdeContextService.Instance.GetCurrentContext();
        if (string.IsNullOrEmpty(ctx?.FilePath)) { return ""; }
        if (!ctx.HasSelection)
        {
            return $"<ide_opened_file>The user opened the file {ctx.FilePath} in the IDE. " +
                   "This may or may not be related to the current task.</ide_opened_file>";
        }
        var head = $"<ide_selection>The user selected the lines {ctx.StartLine} to {ctx.EndLine} " +
                   $"from {ctx.FilePath}";
        const string tail = "This may or may not be related to the current task.</ide_selection>";
        // With the text, the shape is the VS Code webview's: what the CLI's readers expect.
        // Without, the tag ends on the path rather than trailing a colon over nothing.
        return Options.AgentsOptions.Chat.SendSelectionText
            ? $"{head}:\n{ctx.SelectedText ?? ""}\n\n{tail}"
            : $"{head}. {tail}";
    }

    private void HandleRespondPermission(JObject data, int? id)
    {
        var p = data.ToObject<Contracts.RespondPermissionNotification>();
        var toolUseId = p.ToolUseId ?? "";
        var response = new ToolPermissionResponse
        {
            Allow = p.Allowed,
            // Free-text "tell Claude what to do instead" → the deny message.
            DenyMessage = p.DenyMessage is { Length: > 0 } dm ? dm : "User denied",
            // Opaque CLI structures (tool args / PermissionUpdate) round-tripped
            // to the CLI verbatim; read raw so snake_case keys survive.
            UpdatedInput = data["updatedInput"] as JObject,
            // When the user picks "allow … for this session", the WebView
            // sends back the chosen permission_suggestion(s) to apply.
            UpdatedPermissions = data["updatedPermissions"] as JArray,
        };
        // A plan with a file is answered with what the editor holds, which means reading it.
        if (client.TryGetPendingToolRequest(toolUseId, out var toolName, out var input)
            && toolName == PlanApproval.ToolName
            && PlanApproval.PlanFilePathOf(input) != null)
        {
            RespondToPlan(toolUseId, input, response);
            return;
        }
        // A shell command starts the moment the CLI has this answer. What the person changed in the editor
        // while the question was open is theirs, not the command's, so the picture of the working tree
        // that tells the two apart is brought up to date before the answer goes.
        if (response.Allow && changes is { FollowsCommands: true } && (toolName == "Bash" || toolName == "PowerShell"))
        {
            _ = RespondAfterSnapshotAsync(toolUseId, response);
            return;
        }
        Respond(toolUseId, response);
    }

    private void Respond(string toolUseId, ToolPermissionResponse response)
    {
        // Correlate by tool_use_id so concurrent prompts each answer their own request.
        client.RespondToToolPermission(toolUseId, response);
        Ide.IdeContextService.Instance.CloseDiffFor(toolUseId);
    }

    /// <summary>Answer an allowed shell command once the Changes list has taken its "before". Always
    /// answers: the CLI is waiting, and the snapshot only has to be as good as it can be in the time.
    /// Nothing waits on this task, so every failure is logged here.</summary>
    private async Task RespondAfterSnapshotAsync(string toolUseId, ToolPermissionResponse response)
    {
        try
        {
            using var letGo = new System.Threading.CancellationTokenSource();
            try
            {
                // The snapshot bounds itself to AllowedWait; this is the net under it, a little longer.
                await Task.WhenAny(changes.OnBashAllowedAsync(toolUseId, letGo.Token),
                                   Task.Delay(Core.Changes.SessionChanges.AllowedWait + TimeSpan.FromSeconds(2)));
            }
            catch (Exception ex)
            {
                log.LogException("[changes] permission answer", ex);
            }
            // The answer lets the command go: a picture that finishes after it holds the command's writes.
            letGo.Cancel();
            Respond(toolUseId, response);
        }
        catch (Exception ex)
        {
            log.LogException("[changes] permission answer", ex);
        }
    }

    private void HandleSetSendSelection(JObject data, int? id)
    {
        // Re-emit after the flip so re-opening the eye recovers the current selection instead of
        // waiting for the next editor change.
        entry.Options.SendSelection = data.ToObject<Contracts.SetSendSelectionNotification>().Enabled;
        Ide.IdeContextService.Instance.ResendCurrentContext();
    }

    private void HandleApplyFlagSettings(JObject data, int? id)
    {
        // Model menu controls (effortLevel / alwaysThinkingEnabled /
        // fastMode): merge the provided keys into the flag-settings layer.
        if (data["settings"] is JObject settings) { _ = client.ApplyFlagSettingsAsync(settings); }
    }

    private void HandleSetMaxThinkingTokens(JObject data, int? id)
    {
        var p = data.ToObject<Contracts.SetMaxThinkingTokensNotification>();
        _ = client.SetMaxThinkingTokensAsync(p.MaxThinkingTokens, p.Display);
    }

    private void HandleStop(JObject data, int? id) =>
        // Fire and forget for the WebView, which frees itself the moment it asks: it can't wait on
        // a wedged CLI. The receipt is still worth having: it names the prompts the Stop took
        // with it, which are bubbles to take off screen. A CLI that sends no receipt leaves them
        // where they are, and they run.
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            InterruptReceipt receipt;
            try { receipt = await client.InterruptAsync(true); }
            catch { return; }   // logged by InterruptAsync
            if (receipt.Cancelled.Length == 0) { return; }
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            bridge.Send(BridgeMessages.ToWebView.Chat.PromptsGone, new Contracts.PromptsGoneNotification { Uuids = receipt.Cancelled });
        }).FileAndForget(nameof(WebViewMessageHandler));

    private void HandleCancelPrompt(JObject data, int? id)
    {
        if (id is not int reqId) { return; }
        var uuid = data.ToObject<Contracts.CancelPromptRequest>().Uuid ?? "";
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            // CancelPromptAsync never throws: a refusal is "not cancelled".
            var cancelled = !string.IsNullOrEmpty(uuid) && await client.CancelPromptAsync(uuid);
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            bridge.SendResponse(BridgeMessages.ToWebView.Cli.PromptCancelResult, reqId, new Contracts.CancelPromptResponse
            {
                Uuid = uuid,
                Cancelled = cancelled,
            });
        }).FileAndForget(nameof(WebViewMessageHandler));
    }

    private void HandleSideQuestion(JObject data, int? id)
    {
        if (id is not int reqId) { return; }
        var req = data.ToObject<Contracts.SideQuestionRequest>();
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            // AskSideQuestionAsync never throws: a failure comes back as Error.
            var response = await client.AskSideQuestionAsync(req?.Id ?? "", req?.Question ?? "", req?.History ?? []);
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            bridge.SendResponse(BridgeMessages.ToWebView.Cli.SideQuestionResult, reqId, response);
        }).FileAndForget(nameof(WebViewMessageHandler));
    }

    private void HandleUpdateInstall(JObject data, int? id) =>
        // Nothing is sent back from here: the pane shows progress and outcome from ClaudeUpdate's
        // events, which also fire for a run started from the menu or from another pane.
        _ = ClaudeUpdate.RunAsync();

    private void HandleSetPermissionMode(JObject data, int? id)
    {
        var newMode = data.ToObject<Contracts.SetPermissionModeNotification>().Mode ?? "default";
        // Hot-swap via set_permission_mode; every mode is supported so no respawn is
        // needed. The continuation runs off the UI thread, but bridge.Send marshals
        // CoreWebView2 access itself.
        _ = client.SetPermissionModeAsync(newMode).ContinueWith(_ =>
        {
            // Failure or not (the client logs that itself), tell the WebView what the mode REALLY
            // is. The selector switched optimistically before asking, and the client only advances
            // PermissionMode once the CLI has acked, so on failure this sends the old mode back and
            // the UI rolls itself back. Without it the selector reads "Plan" while the CLI is still
            // in bypass: the one lie that costs files.
            bridge.Send(
                BridgeMessages.ToWebView.Cli.PermissionModeChanged,
                new Contracts.PermissionModeChangedNotification { Mode = client.PermissionMode });
        });
    }

    private void HandleSetModel(JObject data, int? id)
    {
        var newModel = data.ToObject<Contracts.SetModelNotification>().Model;
        _ = client.SetModelAsync(string.IsNullOrEmpty(newModel) ? null : newModel).ContinueWith(_ =>
        {
            // Same rollback as the permission mode: the picker switched before asking, so echo
            // back what the client actually holds. Null means "Default", which the WebView
            // renders as such.
            bridge.Send(
                BridgeMessages.ToWebView.Cli.ModelChanged,
                new Contracts.ModelChangedNotification { Model = client.Model });
        });
    }

    private Task HandleSetRemoteControlAsync(JObject data, int? id) =>
        SetRemoteControlAsync(data.Val("enabled", false), false);

    /// <summary>The Remote Control button and the start-up setting take this same path, so the
    /// chip shows connecting → connected (or the CLI's refusal) either way.</summary>
    internal async Task SetRemoteControlAsync(bool on, bool autoStarted)
    {
        // Before the call: enabling takes a round-trip and the switch would sit still meanwhile.
        SendRemoteControl(on ? "connecting" : "disconnected", autoStarted);
        try
        {
            var url = await client.SetRemoteControlAsync(on);
            SendRemoteControl(on ? "connected" : "disconnected", autoStarted, url);
        }
        // The CLI's own refusals ("/login", "disabled by your organization's policy") read fine and
        // pass through below. These two don't: they name the control subtype and transport details.
        catch (TimeoutException)
        {
            SendRemoteControl("error", autoStarted, detail: "Remote Control did not answer in time.");
        }
        catch (Exception) when (!client.IsRunning)
        {
            SendRemoteControl("error", autoStarted, detail: "The Claude CLI isn't running.");
        }
        catch (Exception ex)
        {
            SendRemoteControl("error", autoStarted, detail: ex.Message);
        }
    }

    private async Task HandleSetRemoteControlAtStartupAsync(JObject data, int? id)
    {
        var enabled = data.ToObject<Contracts.SetRemoteControlAtStartupRequest>().Enabled;
        var path = entry.ClaudePaths.SettingsFile;
        Contracts.SetRemoteControlAtStartupResponse Fail(string error) => new() { Ok = false, Value = !enabled, Error = error };
        Contracts.SetRemoteControlAtStartupResponse resp;
        try
        {
            // Read now, not at startup: a policy can lock it after the session began. Turning it off
            // is always allowed.
            var locked = enabled ? RemoteControlStartup.LockReason(await client.GetSettingsAsync()) : null;
            if (locked != null)
            {
                resp = Fail(locked);
            }
            else
            {
                CliSettingsStore.SetKey(path, RemoteControlStartup.SettingKey, enabled);
                CliSettingsStore.RaiseKeyChanged(path, RemoteControlStartup.SettingKey, enabled);
                resp = new() { Ok = true, Value = enabled };
            }
        }
        catch (Exception ex)
        {
            log.LogException("[settings] remoteControlAtStartup", ex);
            resp = Fail(ex.Message);
        }
        if (id is int reqId)
        {
            bridge.SendResponse(BridgeMessages.ToWebView.Cli.RemoteControlAtStartupResult, reqId, resp);
        }
    }

    private void SendRemoteControl(string status, bool autoStarted, string url = null, string detail = null)
        => bridge.Send(BridgeMessages.ToWebView.Chat.RemoteControl, new Contracts.RemoteControlNotification
        {
            Status = status,
            Url = url,
            Detail = detail,
            AutoStarted = autoStarted,
        });
}
