/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

namespace Corsinvest.VisualStudio.Agents.Chat.Host;

/// <summary>
/// Type names for messages flowing between the WebView (JS) and the VS host (C#).
/// Organized by direction (FromWebView / ToWebView) and domain (Session, Ide, File, Cli, Open, Ui, Conv).
///
/// Naming pattern:
/// - Request  WebView -> C#:  get_<context>_<object>      (e.g. get_session_list)
/// - Command  WebView -> C#:  <verb>_<context>_<object>   (e.g. send_cli_prompt, open_ide_file)
/// - Response C# -> WebView:  <context>_<object>          (e.g. session_list, ide_active_path)
/// - Event    C# -> WebView:  <context>_<state>           (e.g. cli_started, chat_compacted)
/// </summary>
internal static class BridgeMessages
{
    public static class FromWebView
    {
        /// <summary>Session lifecycle and listing.</summary>
        public static class Session
        {
            public const string Fork = "fork_session";

            /// <summary>Ask the CLI to restore the files to the snapshot it took before a user
            /// message, or (with dryRun) only whether it could and with what. The probe is what
            /// tells a checkpoint apart from none: the CLI keeps file history per session, and in
            /// SDK mode only when it was started with it enabled.</summary>
            public const string Rewind = "rewind_files";

            /// <summary>Open VS's diff viewer on one file a rewind would touch: its copy from
            /// before the message against what is on disk now. Fire-and-forget: the answer is the
            /// diff tab, not a response.</summary>
            public const string RewindDiff = "rewind_diff";

            /// <summary>Which of this session's messages actually have a file snapshot, so the
            /// picker can leave out the ones a rewind would do nothing for.</summary>
            public const string GetRewindPoints = "get_rewind_points";
        }

        /// <summary>`@` picker suggestions.</summary>
        public static class File
        {
            public const string GetSuggestions = "get_file_suggestions";
            public const string GetSymbolSuggestions = "get_symbol_suggestions";
            public const string ResolveSymbolRange = "resolve_symbol_range";
        }

        /// <summary>Control of the claude.exe CLI process.</summary>
        public static class Cli
        {
            public const string SendPrompt = "send_cli_prompt";
            public const string Stop = "stop_cli";
            /// <summary>Take one prompt back from the CLI's queue. A request: the answer says
            /// whether it was still there.</summary>
            public const string CancelPrompt = "cancel_cli_prompt";
            /// <summary>A side question (/btw), answered from the session's context without
            /// interrupting the turn. A request: the answer is side_question_result.</summary>
            public const string SideQuestion = "ask_side_question";
            /// <summary>Stop a side question still waiting: the CLI drops it. A notification.</summary>
            public const string CancelSideQuestion = "cancel_side_question";
            public const string SetModel = "set_cli_model";
            public const string SetRemoteControl = "set_remote_control";
            /// <summary>remoteControlAtStartup in this profile's settings.json. A request: the write
            /// can fail (org lock, unreadable file) and the switch must not claim what isn't saved.</summary>
            public const string SetRemoteControlAtStartup = "set_remote_control_at_startup";
            public const string SetPermissionMode = "set_cli_permission_mode";
            public const string RespondPermission = "respond_cli_permission";
            /// <summary>Eye toggle: flips the session's SendSelection option,
            /// honoured by the MCP server when broadcasting selection_changed.</summary>
            public const string SetSendSelection = "set_cli_send_selection";
            /// <summary>Merge keys into the CLI flag-settings layer (effortLevel,
            /// alwaysThinkingEnabled, fastMode): Model menu toggles/slider.</summary>
            public const string ApplyFlagSettings = "apply_cli_flag_settings";
            /// <summary>Thinking toggle → runtime set_max_thinking_tokens (separate from the
            /// flag-settings layer; takes effect immediately, not merged into settings).</summary>
            public const string SetMaxThinkingTokens = "cli_set_max_thinking_tokens";
            /// <summary>Run `claude update` (the update notice's button). Not this pane's process:
            /// the binary on disk, which every pane shares. No payload.</summary>
            public const string UpdateInstall = "update_cli_install";
        }

        /// <summary>Open something somewhere (IDE, browser, our own WebView).</summary>
        public static class Open
        {
            public const string IdeFile = "open_ide_file";
            public const string IdeOutputWindow = "open_ide_output_window";
            public const string ToolOutput = "open_tool_output";
            /// <summary>One-way: open a background task's whole output file, read-only. Keyed by
            /// taskId; the host knows the file from the call that launched the task.</summary>
            public const string TaskOutput = "open_task_output";
            public const string ExternalUrl = "open_external_url";
            public const string DiffDialog = "open_diff_dialog";
            /// <summary>Open an ExitPlanMode's plan in the editor. The host picks what: the plan file
            /// itself while the request waits for its answer (editing it changes what gets approved),
            /// a read-only copy of that call's plan once it is answered.</summary>
            public const string Plan = "open_plan";
            /// <summary>Open the extension's Tools → Options page (General config).</summary>
            public const string Options = "open_options";
            /// <summary>Open a fresh interactive CLI pane (same as the toolbar "+" for CLI).</summary>
            public const string CliTerminal = "open_cli_terminal";
            /// <summary>Open this pane's session picker (same popup as the toolbar History button).</summary>
            public const string SessionHistory = "open_session_history";
            /// <summary>Open a fresh chat pane (same as the toolbar "+" for Chat).</summary>
            public const string ChatPane = "open_chat_pane";
            /// <summary>Open Manage Extensions for this extension's update (the extension update
            /// notice's button). No payload.</summary>
            public const string ExtensionUpdates = "open_extension_updates";
        }

        /// <summary>Manage Claude Code plugins via `claude plugin` one-shot processes
        /// (the live chat process rejects plugin ops: only reload_plugins is in the protocol).</summary>
        public static class Plugins
        {
            public const string List = "plugins_list";
            public const string Install = "plugin_install";
            public const string Uninstall = "plugin_uninstall";
            public const string Update = "plugin_update";
            public const string SetEnabled = "plugin_set_enabled";
            public const string MarketplaceList = "marketplace_list";
            public const string MarketplaceAdd = "marketplace_add";
            public const string MarketplaceRemove = "marketplace_remove";
            public const string MarketplaceRefresh = "marketplace_refresh";
        }

        /// <summary>The files Claude changed in this session, and what to do with each.</summary>
        public static class ChangedFiles
        {
            public const string Get = "get_changed_files";
            /// <summary>Show the file against how it was before Claude's first edit. One-way.</summary>
            public const string Open = "open_changed_file";
            public const string Keep = "keep_changed_file";
            public const string Undo = "undo_changed_file";
            public const string KeepAll = "keep_all_changed_files";
            public const string UndoAll = "undo_all_changed_files";
            /// <summary>Show every listed file's changes in the one window Visual Studio 18 has for it.</summary>
            public const string ReviewAll = "review_all_changed_files";
        }

        /// <summary>Lazy fetch of stripped chat blocks (images, documents, …) and paged history.</summary>
        public static class Chat
        {
            public const string GetImage = "get_chat_image";
            public const string OpenDocument = "open_chat_document";
            /// <summary>Open an attachment still being composed. Carries the bytes inline:
            /// it isn't in the transcript yet, and the File API never gives its path.</summary>
            public const string OpenAttachment = "open_chat_attachment";
            public const string GetHistory = "get_chat_history";
            public const string GetUsage = "get_chat_usage";
            public const string GetContextUsage = "get_chat_context_usage";
            public const string GetStats = "get_chat_stats";
            /// <summary>Fire-and-forget: start the background stats indexing pass (once, on dialog
            /// open). Single-flight host-side: a no-op if one is already running.</summary>
            public const string StartStatsIndex = "start_stats_index";
            public const string GetSubagent = "get_subagent";
            public const string ListSubagents = "list_subagents";
            public const string SubagentCancel = "subagent_cancel";
            /// <summary>Detach one sub-agent from the turn, so the turn stops waiting on it. Keyed
            /// by toolUseId, which is what the CLI takes. One-way.</summary>
            public const string SubagentDetach = "subagent_detach";
            /// <summary>The tail of a background task's output; answered by task_output.</summary>
            public const string GetTaskOutput = "get_task_output";
            public const string GetCompactSummary = "get_compact_summary";
            /// <summary>One-way, no payload: someone is typing. Throttled WebView-side.</summary>
            public const string PromptDraftActivity = "prompt_draft_activity";
            /// <summary>One-way: the composer went off screen (true) or came back (false).</summary>
            public const string SetPromptSuggestionsPaused = "set_prompt_suggestions_paused";
        }

        /// <summary>WebView app-level signals to the host.</summary>
        public static class Ui
        {
            /// <summary>The app mounted and painted its first frame: hide the
            /// native "Initializing…" placeholder now. The host answers it with ui_init.</summary>
            public const string Ready = "webview_ready";

            /// <summary>The / menu's View mode slider moved. Saved like Options → OK and pushed
            /// to every open chat.</summary>
            public const string SetViewMode = "set_view_mode";
        }
    }

    public static class ToWebView
    {
        /// <summary>VS IDE context pushed to the WebView (the selection badge).</summary>
        public static class Ide
        {
            public const string SelectionChanged = "ide_selection_changed";
        }

        /// <summary>`@` picker suggestion response.</summary>
        public static class File
        {
            public const string Suggestions = "file_suggestions";
            public const string SymbolSuggestions = "symbol_suggestions";
            public const string SymbolRange = "symbol_range";
        }

        /// <summary>Answer to a rewind request: the probe's verdict, or the outcome of a real one.</summary>
        public static class Session
        {
            public const string RewindResult = "rewind_result";
            public const string RewindPoints = "rewind_points";
        }

        /// <summary>CLI lifecycle and runtime events.</summary>
        public static class Cli
        {
            public const string Started = "cli_started";
            public const string Exited = "cli_exited";
            public const string Error = "cli_error";
            public const string State = "cli_state";                       // initialize + get_settings, re-sent on respawn
            public const string ModelChanged = "cli_model_changed";
            public const string PromptCancelResult = "cli_prompt_cancel_result";
            public const string SideQuestionResult = "side_question_result";
            public const string RemoteControlAtStartupResult = "remote_control_at_startup_result";
            public const string RemoteControlAtStartupChanged = "remote_control_at_startup_changed";
            public const string PermissionModeChanged = "cli_permission_mode_changed";
        }

        /// <summary>Chat rendering events + lazy responses.</summary>
        public static class Chat
        {
            public const string Cleared = "chat_cleared";
            public const string History = "chat_history";                 // getHistory response (scroll-up)
            public const string HistoryLoaded = "chat_history_loaded";     // unprompted push (open/resume/respawn)
            public const string PromptHistory = "chat_prompt_history";
            public const string UserText = "chat_user_text";
            public const string AssistantText = "chat_assistant_text";
            public const string AssistantTextDelta = "chat_assistant_text_delta";
            public const string ThinkingDelta = "chat_thinking_delta";
            public const string ThinkingEnded = "chat_thinking_ended";
            public const string ToolProgress = "chat_tool_progress";
            public const string ToolPermission = "chat_tool_permission";
            // CLI cancelled a pending permission (interrupt/superseded) → dismiss its banner.
            public const string ToolPermissionCancel = "chat_tool_permission_cancel";
            /// <summary>A pending ExitPlanMode's plan file was saved in the editor → the banner shows
            /// the new text. Keyed by tool_use_id; one for a request already answered is a no-op.</summary>
            public const string PlanUpdated = "chat_plan_updated";
            public const string ToolResult = "chat_tool_result";
            public const string ExchangeEnded = "chat_exchange_ended";
            public const string Compacted = "chat_compacted";
            /// <summary>Notification: drop these messages from the transcript, the CLI retracted
            /// them (refusal fallback), so the model no longer has them. Idempotent: uuids that
            /// name nothing on screen are a no-op.</summary>
            public const string EvictMessages = "chat_evict_messages";
            public const string Status = "chat_status";
            public const string ImageData = "chat_image_data";
            public const string SlashCommands = "chat_slash_commands";
            public const string Usage = "chat_usage";
            public const string ContextUsage = "chat_context_usage";
            public const string Stats = "chat_stats";
            /// <summary>Notification: a background stats indexing pass finished; the WebView
            /// re-reads the stats (cache is now up to date).</summary>
            public const string StatsIndexDone = "chat_stats_index_done";
            public const string RateLimit = "chat_rate_limit";
            /// <summary>The CLI's predicted next prompt, shown as the composer's placeholder.</summary>
            public const string PromptSuggestion = "chat_prompt_suggestion";
            /// <summary>Prompts waiting in the CLI's queue that will never run.</summary>
            public const string PromptsGone = "chat_prompts_gone";
            /// <summary>A CLI advisory (system/informational) shown as a session notice at the top of
            /// the chat, e.g. "session model X isn't recognized by this version".</summary>
            public const string Notice = "chat_notice";
            /// <summary>Remote Control state + session URL for the top banner.</summary>
            public const string RemoteControl = "chat_remote_control";
            public const string Models = "chat_models";
            /// <summary>Response to get_task_output.</summary>
            public const string TaskOutput = "task_output";
            /// <summary>Response to get_subagent: full sub-agent transcript (all blocks).</summary>
            public const string SubagentLoaded = "subagent_loaded";
            /// <summary>Response to list_subagents: the session's past sub-agents.</summary>
            public const string SubagentsListed = "subagents_listed";
            /// <summary>A sub-agent (Agent/Skill/Task) started: show it as active.</summary>
            public const string SubagentStarted = "subagent_started";
            /// <summary>Sub-agent progress: last tool, summary, usage (tokens/tools/duration).</summary>
            public const string SubagentProgress = "subagent_progress";
            /// <summary>A sub-agent ended (status: completed|failed|stopped): remove it.</summary>
            public const string SubagentEnded = "subagent_ended";
            /// <summary>Turn ended: clear all active sub-agents (safety against a missed end).</summary>
            public const string SubagentClear = "subagent_clear";
            /// <summary>A tracked sub-agent changed: a new status, or a new description. A patch
            /// on an existing one, not a new task.</summary>
            public const string SubagentUpdated = "subagent_updated";
            /// <summary>The ids of the sub-agents currently running in the background. The whole
            /// set every time: replace, do not merge.</summary>
            public const string BackgroundTasks = "background_tasks";
            /// <summary>Response to get_compact_summary: a compaction's full summary text.</summary>
            public const string CompactSummaryResult = "compact_summary_result";
            /// <summary>The session's title, as the pane toolbar shows it (custom, AI-generated or
            /// last prompt); null when it has none. Sent on every change and once at start.</summary>
            public const string SessionTitle = "chat_session_title";
        }

        /// <summary>UI bits (app-level state, not the WebView2 control).</summary>
        public static class Ui
        {
            public const string Init = "ui_init";
            /// <summary>Standalone push of the VS Options block (VsOptionsDto), e.g. Tools &gt;
            /// Options changes applied live, without a full re-init.</summary>
            public const string VsSettings = "vs_settings";
            public const string ThemeChanged = "ui_theme_changed";
            /// <summary>Ask the WebView to focus the prompt box (e.g. after a session switch).</summary>
            public const string FocusInput = "ui_focus_input";
            /// <summary>Pre-fill the composer with text (the forked-at message), focused and ready to send.</summary>
            public const string SetComposer = "ui_set_composer";
            /// <summary>Quote reply text into the side question's draft and open its tab.</summary>
            public const string SetSideQuestionDraft = "ui_set_side_question_draft";
            /// <summary>Esc pressed: VS routed its Cancel command to the pane (ChatPaneWindow
            /// claims it so VS doesn't move focus to an open editor). The WebView decides:
            /// stop generation if busy, close an open menu, else no-op.</summary>
            public const string Escape = "ui_escape";
            /// <summary>A key the composition control dropped, claimed by the pane and forwarded
            /// for the page to act on. See <c>HostKeyNotification</c>.</summary>
            public const string HostKey = "ui_host_key";
            /// <summary>See <c>FilesDroppedNotification</c>.</summary>
            public const string FilesDropped = "ui_files_dropped";
        }

        /// <summary>The list of files Claude changed, and the outcome of acting on it.</summary>
        public static class ChangedFiles
        {
            /// <summary>Answer to get_changed_files.</summary>
            public const string List = "changed_files";
            /// <summary>The list changed. Pushed, debounced, whenever a row or a flag does.</summary>
            public const string Updated = "changed_files_updated";
            /// <summary>Answer to keep / undo / keep all / undo all: which files could not be dealt with.</summary>
            public const string ActionResult = "changed_files_action_result";
        }

        /// <summary>Plugin-manager results + the "plugins changed" notice.</summary>
        public static class Plugins
        {
            public const string ListResult = "plugins_list_result";
            public const string MarketplaceListResult = "marketplace_list_result";
            public const string OpResult = "plugin_op_result";
            /// <summary>An op touched active plugins → the prompt shows a non-dismissable
            /// "reload to apply" banner. Sent to the pane that ran the op, not broadcast.</summary>
            public const string Changed = "plugins_changed";
        }
    }
}
