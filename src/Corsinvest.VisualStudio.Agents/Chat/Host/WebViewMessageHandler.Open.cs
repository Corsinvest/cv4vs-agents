/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Core.Panes;
using Corsinvest.VisualStudio.Agents.Helpers;
using Corsinvest.VisualStudio.Agents.Options;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json.Linq;
using System;
using System.IO;

namespace Corsinvest.VisualStudio.Agents.Chat.Host;

/// <summary>WebViewMessageHandler: Open-namespace message handlers (jump to file/edit, tool output, diff, external url, options, CLI terminal).</summary>
internal sealed partial class WebViewMessageHandler
{
    private void HandleIdeFile(JObject data, int? id) => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
                                                              {
                                                                  await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                                                                  var p = data.ToObject<Contracts.IdeFileNotification>();
                                                                  var raw = p.FilePath ?? "";
                                                                  var filePath = ResolveFilePath(raw, out var failure);
                                                                  if (filePath == null)
                                                                  {
                                                                      // Nothing was found anywhere ResolveFilePath looks, so name the path the link
                                                                      // carried rather than one we resolved: that is what the user can act on. The
                                                                      // reason stays open: moved, renamed, deleted, or a temp file Windows cleared out
                                                                      // are all the same miss from here.
                                                                      NoticeOpenFailed(raw, failure);
                                                                      return;
                                                                  }
                                                                  // endLine defaults to startLine when the WebView omits it (single-line open).
                                                                  var endLine = p.EndLine != 0 ? p.EndLine : p.StartLine;
                                                                  await OpenFileInEditorAsync(filePath, p.StartLine, endLine);
                                                              }).FileAndForget(nameof(WebViewMessageHandler));

    private void HandleToolOutput(JObject data, int? id) => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
                                                                 {
                                                                     await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                                                                     var p = data.ToObject<Contracts.ToolOutputNotification>();
                                                                     var toolUseId = p.ToolUseId ?? "";
                                                                     var which = p.Which ?? "out";
                                                                     var agentId = p.AgentId;
                                                                     var toolName = p.ToolName ?? "";
                                                                     if (string.IsNullOrEmpty(toolUseId)) { return; }
                                                                     // Read full content from the JSONL: the WebView only holds preview-capped text, so
                                                                     // this gives the untruncated output. The fallback below is for the Agent ROW: it
                                                                     // carries an agentId (it needs one to fetch its children) while its OWN result lives
                                                                     // in the main transcript, so the sub-agent file has no match for it.
                                                                     var paths = PaneClaudePaths;
                                                                     var workDir = entry.WorkingDirectory;
                                                                     string content = null;
                                                                     // Only the IN side names a file. OUT for a Write is "File created successfully at: …",
                                                                     // which is not the file and must not lend the temp its extension.
                                                                     string filePath = null;
                                                                     // The sub-agent transcript first when there is one, then the main file. Same call, and
                                                                     // the agentId is what picks the file it reads.
                                                                     foreach (var lookIn in string.IsNullOrEmpty(agentId) ? [null] : new[] { agentId, null })
                                                                     {
                                                                         if (which == "in")
                                                                         {
                                                                             (content, filePath) = FindToolInput(workDir, client.SessionId, toolUseId, paths, toolName, lookIn);
                                                                         }
                                                                         else
                                                                         {
                                                                             content = FindToolResult(workDir, client.SessionId, toolUseId, paths, lookIn);
                                                                         }
                                                                         if (!string.IsNullOrEmpty(content)) { break; }
                                                                     }

                                                                     if (string.IsNullOrEmpty(content))
                                                                     {
                                                                         log.Debug(() => $"[open-output] no content found for tool_use_id={toolUseId}");
                                                                         return;
                                                                     }

                                                                     // Strip the CLI's <tool_use_error> wrapper (protocol detail).
                                                                     // Same regex as the WebView's `_cleanResult`.
                                                                     var m = System.Text.RegularExpressions.Regex.Match(content,
                                                                                                                       @"<tool_use_error>([\s\S]*?)</tool_use_error>",
                                                                                                                       System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                                                                     if (m.Success) { content = m.Groups[1].Value.Trim(); }
                                                                     // The IN side is already indented by ProjectInput; this is the OUT side.
                                                                     content = TryIndentJson(content);
                                                                     OpenReadOnlyTemp(TempFileName(toolName, which, filePath, toolUseId), content);
                                                                 }).FileAndForget(nameof(WebViewMessageHandler));

    /// <summary>The whole output of a background shell, where its detail shows only the tail. Read
    /// with FileShare.ReadWrite: the CLI still holds the file open while the command runs.</summary>
    private void HandleTaskOutputOpen(JObject data, int? id) => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
    {
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        var taskId = data.ToObject<Contracts.TaskOutputOpenNotification>().TaskId ?? "";
        var path = string.IsNullOrEmpty(taskId) ? null : taskOutputPathOf(taskId);
        // Said on screen, not only logged: the button is always there, and the path is unknown
        // after a respawn or when the CLI did not name it.
        if (path is null || !File.Exists(path))
        {
            NoticeOpenFailed(path ?? $"{taskId}.output", path is null ? "output file not known" : "not found");
            return;
        }
        string content;
        try
        {
            using var reader = new StreamReader(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete),
                                                System.Text.Encoding.UTF8);
            content = await reader.ReadToEndAsync();
        }
        catch (Exception ex)
        {
            log.LogException($"[open-output] read {path}", ex);
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            NoticeOpenFailed(path, "could not be read");
            return;
        }
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
        OpenReadOnlyTemp($"shell-{taskId}.output.txt", content);
    }).FileAndForget(nameof(WebViewMessageHandler));

    /// <summary>Write <paramref name="content"/> to a temp file named <paramref name="name"/>, mark it
    /// read-only and open it in the editor.</summary>
    private void OpenReadOnlyTemp(string name, string content)
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        var tmpPath = Path.Combine(Path.GetTempPath(), name);
        // Clear the flag before rewriting: a previous open left the file read-only, and
        // WriteAllText would throw on it.
        try
        {
            if (File.Exists(tmpPath)) { File.SetAttributes(tmpPath, FileAttributes.Normal); }
        }
        catch (Exception ex) { log.Warn($"[open-output] could not clear read-only on {tmpPath}: {ex.Message}"); }
        File.WriteAllText(tmpPath, content, System.Text.Encoding.UTF8);
        // Read-only on purpose: this is a copy of what a tool call carried at that turn, and with the
        // real extension it looks even more like the source file. Editing it would change nothing on
        // disk, which is worth making obvious rather than discovering.
        try { File.SetAttributes(tmpPath, FileAttributes.ReadOnly); }
        catch (Exception ex) { log.Warn($"[open-output] could not mark {tmpPath} read-only: {ex.Message}"); }
        VsShellUtilities.OpenDocument(ServiceProvider.GlobalProvider, tmpPath,
            Microsoft.VisualStudio.VSConstants.LOGVIEWID.TextView_guid, out _, out _, out var frame);
        frame?.Show();
    }

    private void HandleDiffDialog(JObject data, int? id)
    {
        var p = data.ToObject<Contracts.DiffDialogNotification>();
        var toolUseId = p.ToolUseId ?? "";
        if (string.IsNullOrEmpty(toolUseId)) { return; }

        // The sub-agent transcript first when there is one, then the main file: same order and
        // same reason as HandleToolOutput: an Agent row carries an agentId while its own tool_use
        // lives in the main transcript, so neither file alone answers for every row.
        var agentId = p.AgentId ?? "";
        JObject input = null;
        foreach (var lookIn in string.IsNullOrEmpty(agentId) ? [null] : new[] { agentId, null })
        {
            input = FindToolInputRaw(entry.WorkingDirectory, client.SessionId, toolUseId,
                                     PaneClaudePaths, lookIn);
            if (input != null) { break; }
        }
        if (input == null)
        {
            log.Warn($"[diff] no tool_use {toolUseId} in the transcript: nothing to compare");
            return;
        }

        _ = Ide.IdeContextService.Instance.ShowDiffAsync(
            toolUseId,
            input.Val("file_path", ""),
            input.Val("old_string", ""),
            // Write has no old/new pair: its whole content is the new side, against an empty one.
            input.Val("new_string") ?? input.Val("content", ""),
            leftLabel: "Original", rightLabel: "Proposed");
    }

    private void HandleIdeOutputWindow(JObject data, int? id) => OutputWindowLogger.ActivatePane();

    private void HandleExternalUrl(JObject data, int? id)
    {
        var url = data.ToObject<Contracts.ExternalUrlNotification>().Url ?? "";
        // Two characters at least, so a drive letter is not taken for a scheme. Anything with one
        // goes to the shell untouched: in a URL a '%' is an escape, not a variable. Except file:, which
        // is a path like any other and gets the same checks.
        if (!url.StartsWith("file:", StringComparison.OrdinalIgnoreCase)
            && System.Text.RegularExpressions.Regex.IsMatch(url, @"^[A-Za-z][A-Za-z0-9+.\-]+:"))
        {
            ShellHelpers.OpenExternal(url);
            return;
        }
        // A document link written as a bare path (an .html report): resolved like a file link, then
        // handed to the shell as a path, which opens it in the browser.
        var path = ResolveFilePath(url, out var failure);
        if (path == null)
        {
            NoticeOpenFailed(url, failure);
            return;
        }
        // The shell runs a script it is handed: only a page goes to it.
        if (Path.GetExtension(path).ToLowerInvariant() is not (".html" or ".htm"))
        {
            OpenFileInEditorAsync(path, 0, 0).FileAndForget(nameof(WebViewMessageHandler));
            return;
        }
        ShellHelpers.OpenExternal(path);
    }

    private void HandleOptions(JObject data, int? id)
    {
        var page = data.ToObject<Contracts.OpenOptionsNotification>().Page ?? "";
        AgentsPackage.Instance?.ShowOptionPage(page.ToLowerInvariant() switch
        {
            "chat" => typeof(AgentsChatPage),
            "debug" => typeof(AgentsDebugPage),
            "profiles" => typeof(AgentsProfilesPage),
            _ => typeof(AgentsGeneralPage),
        });
    }

    private void HandleSetViewMode(JObject data, int? id) =>
        AgentsOptions.SetViewMode(data.ToObject<Contracts.SetViewModeNotification>().Mode switch
        {
            "focus" => ChatViewMode.Focus,
            "hideToolCalls" => ChatViewMode.HideToolCalls,
            _ => ChatViewMode.Full,
        });

    private void HandleCliTerminal(JObject data, int? id) =>
        // Same as the toolbar "+" for CLI: a fresh interactive terminal pane, inheriting
        // this chat's profile.
        Core.Panes.PaneLauncher.OpenNew(PaneKind.Cli, entry.Profile);

    private void HandleChatPane(JObject data, int? id) =>
        // Same as the toolbar "+" for Chat: a new pane on its own session, inheriting this
        // chat's profile. Distinct from /clear, which restarts the conversation in place.
        Core.Panes.PaneLauncher.OpenNew(PaneKind.Chat, entry.Profile);

    private void HandleSessionHistory(JObject data, int? id) =>
        // The picker is WPF and lives in the toolbar; the entry carries the callback so the
        // command opens the very same popup as the History button.
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            entry.ShowHistoryAction?.Invoke();
        }).FileAndForget(nameof(WebViewMessageHandler));
}
