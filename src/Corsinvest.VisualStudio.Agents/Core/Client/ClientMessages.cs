/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

namespace Corsinvest.VisualStudio.Agents.Core.Client;

/// <summary>Wire-level type and subtype names for stream-json messages exchanged with claude.exe.</summary>
internal static class ClientMessages
{
    // Top-level type field on every line of stdin/stdout.
    public static class Type
    {
        public const string User = "user";
        public const string Assistant = "assistant";
        public const string System = "system";
        public const string Result = "result";
        public const string ControlRequest = "control_request";
        public const string ControlResponse = "control_response";
        // The CLI aborts one of ITS in-flight control_requests to us (typically a can_use_tool
        // whose turn was interrupted/superseded). We must drop the matching pending UI (the
        // permission banner); else it hangs as a zombie. `request_id` at top level.
        public const string ControlCancelRequest = "control_cancel_request";
        public const string RateLimitEvent = "rate_limit_event";
        public const string StreamEvent = "stream_event";
        public const string ToolProgress = "tool_progress";
        // Emitted when the CLI resets the conversation (/clear): a new_conversation_id
        // follows, then a fresh system/init with the new session_id.
        public const string ConversationReset = "conversation_reset";
        // One per prompt, ours included: {command_uuid, state}. The CLI's own account of where a
        // prompt written on stdin stands in its queue.
        public const string CommandLifecycle = "command_lifecycle";
        // The CLI's guess at the user's next prompt: at most one per turn, after `result`, only
        // when `initialize` asked for it. Never written to the session file.
        public const string PromptSuggestion = "prompt_suggestion";
    }

    // subtype on system messages.
    public static class SystemSubtype
    {
        public const string Init = "init";
        // "started" for a control request that takes a while (side_question): no payload we use.
        public const string ControlRequestProgress = "control_request_progress";
        public const string CompactBoundary = "compact_boundary";
        // Transient work status: {status:"compacting"} at start, {status:null} at end. Drives the
        // spinner's "Compacting…" label. Other status values are possible; only compacting is used.
        public const string Status = "status";
        // The only signal that the Remote Control bridge dropped after it was enabled.
        public const string BridgeState = "bridge_state";
        public const string CommandsChanged = "commands_changed";
        public const string TaskStarted = "task_started";
        public const string TaskProgress = "task_progress";
        // Patch on a running task: the subset of its state that changed (status, is_backgrounded…).
        // A task always starts in the foreground, so being backgrounded arrives only here.
        public const string TaskUpdated = "task_updated";
        public const string TaskNotification = "task_notification";
        // Authoritative list of the session's active background tasks (agents). Empty `tasks` = none
        // running: the reliable signal for "everything, main + agents, is finished".
        public const string BackgroundTasksChanged = "background_tasks_changed";
        // Authoritative cumulative thinking-token estimate for the in-flight thinking block.
        public const string ThinkingTokens = "thinking_tokens";
        // The model refused and the CLI fell back to another one. Carries
        // `retracted_message_uuids`: messages already delivered to us that are no longer part of
        // the conversation: the model never saw them, so leaving them on screen makes what the
        // user reads diverge from what the model knows. Emitted AFTER the retraction, so it is an
        // eviction order, not a warning.
        public const string ModelRefusalFallback = "model_refusal_fallback";
        // A slash command's own output ("Current model: …", "Unknown command: …", "/x isn't available",
        // /config|/context usage). content = "<local-command-stdout>…</local-command-stdout>" (or -stderr).
        // The WebView renders it as a slash-result pill (parseLocalCommandOutput on the UserText text).
        public const string LocalCommand = "local_command";
        // A CLI advisory about the session: {content, level: info|notice|suggestion|warning}. E.g.
        // "Session model claude-opus-5 could not be restored (not a model this version recognizes)".
        // Surfaced as a session notice at the top of the chat.
        public const string Informational = "informational";
    }

    // subtype on control_request messages.
    public static class ControlSubtype
    {
        // Outbound (we send these to the CLI)
        public const string Initialize = "initialize";
        public const string SetModel = "set_model";
        public const string SetPermissionMode = "set_permission_mode";
        public const string SetMaxThinkingTokens = "set_max_thinking_tokens";
        public const string Interrupt = "interrupt";
        public const string GetUsage = "get_usage";
        // A one-shot question answered by a forked agent over the session's context: no tools,
        // one turn, nothing written to the session. Runs beside a turn without stopping it.
        public const string SideQuestion = "side_question";
        public const string GetContextUsage = "get_context_usage";
        public const string RewindFiles = "rewind_files";
        public const string CancelAsyncMessage = "cancel_async_message";
        public const string SeedReadState = "seed_read_state";
        public const string McpSetServers = "mcp_set_servers";
        public const string ReloadPlugins = "reload_plugins";
        public const string McpReconnect = "mcp_reconnect";
        public const string McpToggle = "mcp_toggle";
        public const string McpStatus = "mcp_status";
        public const string StopTask = "stop_task";
        // The tail of a background task's output (8 KB at most), with its total size. Answers for a
        // task that has already ended too.
        public const string GetTaskOutput = "get_task_output";
        // Detach a running task from the turn: the blocking tool call returns at once and the turn
        // carries on, while the task keeps going and reports its end as usual. With a tool_use_id,
        // only that one; without, all of them, the CLI's own Ctrl+B.
        //
        // Named for what it does, because the wire value does not: "background_tasks" here is a
        // VERB (detach these), one underscore away from the background_tasks_changed EVENT (here
        // is the list), and the two mean opposite things. One-way: nothing brings a task back.
        public const string DetachTask = "background_tasks";
        public const string ApplyFlagSettings = "apply_flag_settings";
        public const string GetSettings = "get_settings";
        public const string GenerateSessionTitle = "generate_session_title";
        public const string RenameSession = "rename_session";
        public const string ListModels = "list_models";
        // Payload field is `enabled`; `enable` is accepted but answers success with no body.
        public const string RemoteControl = "remote_control";
        // One boolean per CLI process: a respawned or resumed session starts unpaused.
        public const string SetPromptSuggestionsPaused = "set_prompt_suggestions_paused";
        // Someone is typing in our composer. Between turns the CLI may warm the next request.
        public const string PromptDraftActivity = "prompt_draft_activity";

        // Inbound (the CLI sends these to us)
        public const string CanUseTool = "can_use_tool";
        public const string HookCallback = "hook_callback";
        public const string McpMessage = "mcp_message";
        public const string Elicitation = "elicitation";

        // Response statuses
        public const string Success = "success";
        public const string Error = "error";
    }

    // JSON field names on entries written to the JSONL session files.
    public static class JsonlEntryType
    {
        public const string CustomTitle = "custom-title";
        public const string AiTitle = "ai-title";
        public const string LastPrompt = "last-prompt";
        public const string PermissionMode = "permission-mode";
    }
}
