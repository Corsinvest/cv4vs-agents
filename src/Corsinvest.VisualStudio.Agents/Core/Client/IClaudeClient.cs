/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Threading.Tasks;

namespace Corsinvest.VisualStudio.Agents.Core.Client;

/// <summary>
/// High-level typed client for claude.exe. Wraps the NDJSON control protocol
/// on stdin/stdout and exposes hot-swap operations (model, permission mode, interrupt)
/// without respawning the process.
/// </summary>
public interface IClaudeClient : IDisposable
{
    string WorkingDirectory { get; }
    string SessionId { get; }
    string Model { get; }
    string PermissionMode { get; }
    /// <summary>Whether THIS process is keeping file snapshots, read from the environment at
    /// launch, so it does not follow a change to the option until the next chat.</summary>
    bool FileCheckpoints { get; }
    bool IsRunning { get; }
    /// <summary>AccountInfo from the last init (email, organization,
    /// subscriptionType, apiProvider). Null until init / for 3P sessions.</summary>
    AccountInfo Account { get; }

    /// <summary>Serves an inbound MCP JSON-RPC message (CLI `mcp_message`) and returns
    /// the JSON-RPC response string. Host wires this to the MCP dispatcher.</summary>
    Func<string, Task<string>> McpMessageHandler { get; set; }
    /// <summary>Name to register the in-process SDK MCP server under (tools become
    /// mcp__&lt;name&gt;__*). Null = don't register (e.g. the CLI pane uses WS instead).</summary>
    string SdkMcpServerName { get; set; }

    /// <summary>
    /// Configures the client without launching the process. The process will be started
    /// lazily on the first <see cref="SendPrompt"/>. If a process is already running and
    /// the working directory changed, it is killed so the next send respawns with the new options.
    /// </summary>
    void Prepare(ClientOptions options);

    /// <summary>Starts claude.exe eagerly with the given options.</summary>
    Task StartAsync(ClientOptions options);

    /// <summary>Gracefully stops the process.</summary>
    Task StopAsync();

    // Session operations: these encapsulate respawn vs hot-swap.
    Task NewSessionAsync();
    Task ResumeSessionAsync(string sessionId, string permissionMode = null);

    // Hot-swap operations: these must never respawn the process.
    Task SetModelAsync(string model);
    Task SetPermissionModeAsync(string mode);
    /// <summary>Turn Remote Control on or off on the live session. Returns the claude.ai
    /// session URL when enabling, null when disabling; throws with the CLI's own readable
    /// message when it refuses.</summary>
    Task<string> SetRemoteControlAsync(bool enabled);
    /// <summary>Epoch of the Remote Control bridge currently enabled, null when there is none.
    /// Tells a `bridge_state` from the live bridge apart from one a replaced bridge sent late.</summary>
    int? BridgeEpoch { get; }
    /// <summary>Stop the running turn. With <paramref name="cancelQueued"/> the prompts still
    /// waiting in the CLI's queue are dropped too, and the receipt names them.</summary>
    Task<InterruptReceipt> InterruptAsync(bool cancelQueued);
    /// <summary>Drop one prompt from the CLI's queue. False when the CLI had already read it.</summary>
    Task<bool> CancelPromptAsync(string uuid);
    /// <summary>Plan usage, raw; null on error.</summary>
    /// <param name="includeBehaviors">Adds the day and week breakdown, which can keep the CLI busy for tens of
    /// seconds.</param>
    Task<JObject> GetUsageAsync(bool includeBehaviors);
    /// <summary>Ask a side question (/btw) without interrupting the turn. Never throws: a
    /// refusal, a timeout or a missing process comes back as <c>Error</c>.</summary>
    Task<Contracts.SideQuestionResponse> AskSideQuestionAsync(string key, string question, Contracts.SideQuestionHistoryItem[] history);
    /// <summary>Stops the side question asked under <paramref name="key"/>, if still waiting.</summary>
    void CancelSideQuestion(string key);
    Task<JObject> GetContextUsageAsync();
    /// <summary>Merge keys into the CLI's flag-settings layer (effortLevel,
    /// alwaysThinkingEnabled, fastMode, …). Used by the Model menu controls.</summary>
    Task ApplyFlagSettingsAsync(object settings);
    /// <summary>Enable/disable extended thinking at runtime. display parameter is omitted when null
    /// so the CLI keeps the session mode.</summary>
    Task SetMaxThinkingTokensAsync(int maxThinkingTokens, string display);
    /// <summary>Read the CLI's current settings (effortLevel, alwaysThinkingEnabled,
    /// fastMode, switchModelsOnFlag, …) to seed the Model menu toggles. Null on error.</summary>
    Task<JObject> GetSettingsAsync();
    /// <summary>Restore the files to the snapshot the CLI took before that user message. With
    /// dryRun it only reports whether it could, and with what (canRewind, filesChanged, insertions,
    /// deletions): the one way to know a checkpoint exists. Null when the CLI refused.</summary>
    Task<JObject> RewindFilesAsync(string userMessageId, bool dryRun);
    Task StopTaskAsync(string taskId);
    /// <summary>The raw get_task_output answer for a background task; null when the CLI refused.</summary>
    Task<JObject> GetTaskOutputAsync(string taskId);

    /// <summary>Detach a running task from the turn, keyed by tool_use_id, unlike the stop above.
    /// One-way: nothing brings it back.</summary>
    Task DetachTaskAsync(string toolUseId = null);

    /// <summary>Pause (true) or resume prompt suggestions while the composer is off screen.</summary>
    Task SetPromptSuggestionsPausedAsync(bool paused);

    /// <summary>Someone is typing in the composer.</summary>
    Task NotePromptDraftActivityAsync();

    /// <summary>Generates a short AI title for the session via CLI (uses Haiku under the hood).</summary>
    Task<string> GenerateSessionTitleAsync(string description, bool persist = false);

    /// <summary>Asks the live CLI for the model catalogue (the list `initialize` seeds at startup),
    /// on demand. Empty when the CLI predates `list_models` or answers without models.</summary>
    Task<IReadOnlyList<ModelInfo>> ListModelsAsync();

    Task<McpStatus> GetMcpStatusAsync();
    Task McpReconnectAsync(string serverName);
    Task McpToggleAsync(string serverName, bool enabled);

    /// <summary><paramref name="priority"/> is `later` for a prompt that must wait for the end
    /// of the running turn, null otherwise.</summary>
    void SendPrompt(JArray contentBlocks, string uuid, string priority);

    /// <summary>Responds to a ToolPermissionRequested event, correlating by the
    /// stable <c>tool_use_id</c> (not the internal control request_id). Supports
    /// concurrent permission prompts: each tool maps to its own pending request.
    /// Returns false when the tool_use_id has no pending request (already answered
    /// or unknown).</summary>
    bool RespondToToolPermission(string toolUseId, ToolPermissionResponse response);

    /// <summary>The tool and input of a can_use_tool still waiting for its answer: the CLI's own
    /// copy, as it asked. False once it is answered or cancelled, or its process is gone.</summary>
    bool TryGetPendingToolRequest(string toolUseId, out string toolName, out JObject input);

    /// <summary>The pending ExitPlanMode whose plan file is <paramref name="planFilePath"/>, if any.
    /// Lets a save in the editor find its request without the caller tracking requests itself.</summary>
    bool TryFindPendingPlan(string planFilePath, out string toolUseId, out JObject input);

    /// <summary>True while an ExitPlanMode waits for its answer: a cheap early-out for a listener
    /// that hears every save in the IDE.</summary>
    bool HasPendingPlan { get; }

    /// <summary>True while any tool permission is waiting on the user: the CLI is blocked on a
    /// human, not computing. Tracked here because this is where the pending requests already live,
    /// cleared on answer, on cancel and on process exit alike.</summary>
    bool HasPendingToolPermission { get; }

    /// <summary>Responds to a HookCallback event (raw payload, since hook response shape depends on event).</summary>
    void RespondToHookCallback(string requestId, object response);

    event EventHandler<InitializedEventArgs> Initialized;
    /// <summary>The CLI startup state (model + toggles from initialize+get_settings), gathered without
    /// a user turn so the UI can seed on open. Fired once per StartProcess (open + respawn).</summary>
    event EventHandler<CliStateReceivedEventArgs> CliStateReceived;
    /// <summary>Model catalogue from the `initialize` control response (models +
    /// effort levels + capability flags). How the UI learns models without a static table.</summary>
    event EventHandler<ModelsReceivedEventArgs> ModelsReceived;
    event EventHandler<AssistantMessageEventArgs> AssistantMessageReceived;
    event EventHandler<UserMessageEventArgs> UserMessageReceived;
    event EventHandler<PromptLifecycleEventArgs> PromptLifecycleChanged;
    event EventHandler<ResultEventArgs> ResultReceived;
    event EventHandler<ToolPermissionRequestEventArgs> ToolPermissionRequested;
    /// <summary>The CLI cancelled a pending can_use_tool (interrupt / superseded turn): the
    /// permission banner for that tool_use must be dismissed.</summary>
    event EventHandler<ToolPermissionCancelledEventArgs> ToolPermissionCancelled;
    /// <summary>A pending permission was answered. The CLI sends nothing back for it: the answer
    /// is outbound, so a listener that tracks "is this pane blocked on the user" has no other way
    /// to learn the wait is over.</summary>
    event EventHandler<string> ToolPermissionResolved;

    /// <summary>Any inbound frame that is not an answer to one of our own control requests, i.e.
    /// proof the CLI is still working.</summary>
    event EventHandler ActivityObserved;
    event EventHandler<HookCallbackEventArgs> HookCallbackRequested;
    event EventHandler<RateLimitEventArgs> RateLimitReceived;
    /// <summary>The CLI's predicted next prompt (never empty).</summary>
    event EventHandler<string> PromptSuggestionReceived;
    /// <summary>`system/bridge_state`: Remote Control connection state changes on the live session.</summary>
    event EventHandler<BridgeStateEventArgs> BridgeStateChanged;
    event EventHandler<AssistantTextDeltaEventArgs> AssistantTextDelta;
    event EventHandler<AssistantThinkingDeltaEventArgs> AssistantThinkingDelta;
    event EventHandler<ToolProgressEventArgs> ToolProgressReceived;
    event EventHandler<JObject> SystemMessageReceived;
    event EventHandler<string> SessionIdChanged;
    /// <summary>The CLI moved to another permission mode on its own: a plan approved from the
    /// ExitPlanMode dialog, Shift+Tab or /plan from a remote terminal, a rewind. Arg = the new mode.</summary>
    event EventHandler<string> PermissionModeChanged;
    event EventHandler<string> ConversationReset;
    event EventHandler<string> Error;
    event EventHandler<ProcessStartedEventArgs> ProcessStarted;
    event EventHandler<ProcessExitedEventArgs> ProcessExited;
}
