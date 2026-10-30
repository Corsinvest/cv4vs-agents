/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

using Corsinvest.VisualStudio.Agents.Chat.Host;
using Corsinvest.VisualStudio.Agents.Core.Changes;
using Corsinvest.VisualStudio.Agents.Core.Client;
using Corsinvest.VisualStudio.Agents.Core.Panes;
using Corsinvest.VisualStudio.Agents.Core.Sessions;
using Corsinvest.VisualStudio.Agents.Ide;
using Corsinvest.VisualStudio.Agents.Options;
using Microsoft.VisualStudio.PlatformUI;
using Microsoft.VisualStudio.Shell;
using Newtonsoft.Json.Linq;
using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;

namespace Corsinvest.VisualStudio.Agents.Chat.Pane;

public partial class ChatPaneControl : PaneControlBase
{
    public override bool SupportsTitleEditing => true;

    /// <summary>New instance per call, keyed on the pane's current working directory (constant for
    /// the pane's lifetime). These callers read one session at a time, so the scan cache a
    /// long-lived instance would keep buys them nothing.</summary>
    private SessionManager Sessions => new(PaneClaudePaths, Entry.WorkingDirectory, _log);

    /// <summary>Re-read the freshest title (custom/ai/last-prompt) for the current
    /// session from its JSONL. Called on load/fork and at turn end so a generated
    /// or refined ai-title shows up. A user rename writes a custom-title, which the
    /// scan returns with top priority, so this never clobbers a manual rename.</summary>
    private void RefreshTitleFromDisk()
    {
        var sid = _client?.SessionId;
        if (string.IsNullOrEmpty(sid)) { return; }
        var title = Sessions.ScanTitle(sid);
        if (!string.IsNullOrWhiteSpace(title)) { SetSessionTitle(title); }
    }

    public override void RenameSession(string newTitle)
    {
        var sid = _client?.SessionId;
        if (string.IsNullOrEmpty(sid) || string.IsNullOrWhiteSpace(newTitle)) { return; }

        // Show it straight away: the write below is the slow part, and it can't fail in a way
        // the user could act on.
        SetSessionTitle(newTitle);

        // A live CLI holds the JSONL open and keeps the title in memory: appending to the file
        // behind its back races its own writes and leaves it believing the old title. Ask it to
        // rename instead, and let it persist. Only write the file ourselves when there is no CLI
        // to compete with, or when it is too old to know the request.
        if (_client?.IsRunning != true)
        {
            Sessions.Rename(sid, newTitle);
            return;
        }
        _ = RenameThroughClientAsync(sid, newTitle);
    }

    private async Task RenameThroughClientAsync(string sessionId, string newTitle)
    {
        try
        {
            if (await _client.RenameSessionAsync(newTitle)) { return; }
        }
        catch (Exception ex)
        {
            _log.LogException("[chat] rename_session", ex);
        }
        Sessions.Rename(sessionId, newTitle);
    }

    /// <summary>Fresh conversation in THIS pane. Mirrors the Session.New
    /// handler: clear the transcript, then start a new client session.</summary>
    public override void NewSession()
    {
        _bridge?.Send(BridgeMessages.ToWebView.Chat.Cleared, null);
        SetSessionTitle(null); // fresh chat: no title until the first turn generates one
        _changes?.BeginSession(null, resume: false);
        // Here rather than in OnProcessStarted alone: the respawn kills the old process with its
        // transport detached, so if the new one fails to start no event arrives at all and the
        // pane would read as busy until the watchdog.
        AbandonTurnState();
        // The new session keeps the pane's current model/mode (NewSessionAsync reuses the
        // client's Model/PermissionMode); the respawn's system/init re-arms the gate, which
        // re-populates the selector: no seed push needed here.
        _ = _client?.NewSessionAsync();
        // Nothing else focuses the composer here: the pane is already active, so the frame doesn't
        // change and PaneWindowBase's activation path never runs. Without this the user has to
        // click into an empty chat before typing.
        FocusInput();
    }

    /// <summary>Resume a past session in THIS pane: clear the transcript,
    /// load its history into the WebView, then resume the client. Called directly by the
    /// toolbar's History dropdown. Permission mode / model reach the selector via the gate's
    /// ui_init, re-armed by the respawn's fresh system/init.</summary>
    public override void LoadSession(string sessionId)
    {
        if (string.IsNullOrEmpty(sessionId) || _client == null) { return; }
        // Clear first, on the click itself: the read below is off-thread now, and the transcript
        // would otherwise sit there showing the old session while the new one loads.
        // Never SameSession, even when the pick is the session on screen: reopening it from the
        // history is a fresh start, and the drawer closes as for any other.
        _bridge?.Send(BridgeMessages.ToWebView.Chat.Cleared, new Contracts.ClearedNotification());
        AbandonTurnState();
        // Two picks in a row are two reads in flight, finishing in whatever order the file sizes
        // decide rather than in click order.
        var generation = ++_loadGeneration;
        _changes?.BeginSession(sessionId, resume: true);
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            try
            {
                // Off-thread: this runs on the click that opened the History dropdown, and the read
                // is disk + JSON parse (~200ms on a big session).
                var (mode, page, info) = await Task.Run(() => ReadSessionState(sessionId));
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                // Superseded by a later pick, or the pane torn down while we read; either way
                // nobody is looking at this session any more.
                if (generation != _loadGeneration || _disposed) { return; }
                SendHistoryPage(page, sessionId);
                SetSessionTitle(info?.CustomTitle ?? info?.AiTitle ?? info?.LastPrompt);
                // Pass the session's own mode so the respawned CLI runs on what
                // the selector shows (not the client's leftover state). Model isn't
                // passed: --resume re-emits the session's own model via init.
                _ = _client.ResumeSessionAsync(sessionId, mode);
            }
            catch (Exception ex)
            {
                // The transcript is already cleared: swallowed, this leaves a blank pane and no
                // reason for it.
                _log.LogException($"[chat] load session {sessionId}", ex);
            }
        });
    }

    /// <summary>Read a session once: its permission mode (the CLI doesn't restore this from
    /// --resume, so it must be re-sent explicitly), plus the first transcript page and its info.
    /// Model is NOT read here: it comes from the CLI's own init re-emit on resume, via the gate.
    /// The caller decides WHEN to push each piece to the WebView (order differs between InitAsync
    /// and LoadSession). Shared so auto-resume and fork restore the same state a menu-picked
    /// session does. Reads the workdir off the entry (constant, valid even before _client exists:
    /// InitAsync calls this pre-client).</summary>
    private (string mode, SessionManager.HistoryPage page, SessionInfo info) ReadSessionState(string sessionId)
    {
        var page = Sessions.ReadHistoryRaw(sessionId, SessionManager.HistoryBatchSize, -1, out var info);
        var mode = info?.PermissionMode ?? "default";
        return (mode, page, info);
    }

    /// <summary>Push the boot state the host owns outright: pane config and VS options. Neither
    /// waits on claude.exe, so this goes out the moment the WebView is up, ahead of any history.
    /// The CLI's own state follows on cli_state when it answers.</summary>
    private void SendUiInit()
        => _bridge?.Send(BridgeMessages.ToWebView.Ui.Init, new Contracts.InitPayloadNotification
        {
            Config = new Contracts.InitConfigDto
            {
                WorkingDirectory = Entry.WorkingDirectory ?? "",
#if DEBUG
                InDev = true,
#endif
            },
            VsOptions = PaneVsOptions(),
        });

    /// <summary>The VS Options as they apply to THIS pane. Everything comes straight from the
    /// options page except file checkpointing, which claude.exe reads from its environment at
    /// startup: a session keeps what it was launched with, so the flag has to report the process
    /// rather than the setting: otherwise Rewind would be offered on a session with no snapshots
    /// behind it.</summary>
    private Contracts.VsOptionsDto PaneVsOptions()
    {
        var opts = WebViewBridge.BuildVsOptions();
        if (_client != null) { opts.FileCheckpoints = _client.FileCheckpoints; }
        return opts;
    }

    /// <summary>Send a loaded history page to the WebView (messages + paging), then kick off the
    /// input ↑/↓ prompt history load in the background. Loading a session's transcript always loads
    /// its prompt history too: same act; both read the entry's constant workdir.</summary>
    private void SendHistoryPage(SessionManager.HistoryPage page, string sessionId)
    {
        if (page?.Messages == null) { return; }
        var events = HistoryReplay.ReplayPage(page.Messages, AgentsOptions.Chat.PreviewLines);
        // Sub-agent children are loaded lazily on expand (chevron → preview, Show all → full), the
        // same for the initial page and scroll-up: no preview is pre-appended here anymore.
        // Unprompted push (not a getHistory response) → notification channel, no id.
        _bridge?.Send(BridgeMessages.ToWebView.Chat.HistoryLoaded, new Contracts.HistoryLoadedNotification
        {
            Events = [.. events],
            SessionId = sessionId,
            OldestOffset = page.OldestOffset,
            HasMore = page.HasMore,
        });
        LoadPromptHistory(sessionId);
    }

    /// <summary>Read the typed-prompt history off the UI thread (it's lightweight but
    /// scans the file), then push it to the WebView's input ↑/↓ history. Fire-and-forget:
    /// the chat renders immediately; the prompt history arrives a moment later. Reads the entry's
    /// constant workdir, so it works even before _client exists (InitAsync resume-path).</summary>
    private void LoadPromptHistory(string sessionId)
    {
        if (string.IsNullOrEmpty(sessionId)) { return; }
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            var prompts = await Task.Run(() => Sessions.ReadUserPrompts(sessionId));
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            // Drop a stale result if the user switched sessions while we were reading.
            if (_client?.SessionId == sessionId || _client?.SessionId == null)
            {
                _bridge?.Send(BridgeMessages.ToWebView.Chat.PromptHistory, new Contracts.PromptHistoryNotification { SessionId = sessionId, Prompts = [.. prompts] });
            }
        }).FileAndForget(nameof(ChatPaneControl));
    }

    /// <summary>Focus = the WebView prompt box. Give the WebView2 control the native
    /// focus FIRST (else JS element.focus() only blinks a caret while keys go to VS),
    /// then let the JS handler focus the textarea on the ui_focus_input message.</summary>
    public override void FocusInput()
    {
        _bridge?.FocusWebView();
        _bridge?.Send(BridgeMessages.ToWebView.Ui.FocusInput, null);
    }

    /// <summary>Open the WebView2 native find bar (Ctrl+F), invoked by ChatPaneWindow when it
    /// intercepts the Find command from VS. Returns false if the WebView isn't ready.</summary>
    internal bool ShowFind()
    {
        if (_bridge == null) { return false; }
        _bridge.ShowFind();
        return true;
    }

    /// <summary>Handle Esc, invoked by ChatPaneWindow when it intercepts the Cancel
    /// command from VS. Without this VS treats Esc as "return to editor" and moves
    /// focus to an open document instead of letting the chat consume it (stop
    /// generation / close a menu). Forwarded to the WebView, which decides what to do.
    /// Returns false if the WebView isn't ready.</summary>
    internal bool HandleEscape()
    {
        // A WPF popup over the pane (the session picker) owns Esc first: VS routes Esc through
        // IOleCommandTarget, so the popup never sees the key on its own.
        if (Entry?.DismissHistoryAction?.Invoke() == true) { return true; }
        if (_bridge == null) { return false; }
        _bridge.Send(BridgeMessages.ToWebView.Ui.Escape, null);
        return true;
    }

    /// <summary>Only while the transport is up: a dead client keeps the exited process's id, which
    /// would show as a live PID pointing at nothing (or at whatever reused the number).</summary>
    protected override int CliProcessId => _client is { IsRunning: true } c ? c.Pid : 0;

    /// <summary>The WebView processes behind this pane, for the info dialog (the CLI's own PID is
    /// the base's shared row). What a frozen or misbehaving chat comes down to is "which process is
    /// mine": with several panes open that is otherwise a command-line hunt in Task Manager, so
    /// the renderer is the pane's own, resolved by frame, not the browser's whole list.</summary>
    protected override async Task<IEnumerable<(string Label, string Value)>> ExtraSessionInfoAsync()
    {
        var renderer = _bridge == null ? null : await WithDeadline(_bridge.RendererProcessIdAsync(), "renderer PID");
        return
        [
            ("WebView PID", _bridge?.BrowserProcessId?.ToString() ?? "(not started)"),
            ("WebView renderer", renderer?.ToString() ?? "(unknown)"),
        ];
    }

    /// <summary>The page's own diagnostic report: CLI state as the UI sees it, context usage, and
    /// how heavy the transcript got in DOM nodes. None of it is reachable from here: it lives in
    /// the WebView, so the page is asked for it already formatted (`window.cv.dump()` in
    /// ui/debug.ts: renaming that helper silently empties this section).</summary>
    protected override async Task<IEnumerable<string>> ExtraSessionSectionsAsync()
    {
        if (_bridge == null) { return []; }
        var report = await WithDeadline(_bridge.EvalAsync("window.cv ? window.cv.dump() : null"), "diagnostic");
        return string.IsNullOrWhiteSpace(report) ? [] : [report];
    }

    /// <summary>Await `call`, giving up after two seconds. Both info-dialog round-trips go through
    /// the browser, which delivers on the UI thread: a renderer that is busy or gone would
    /// otherwise leave the dialog waiting on a row that is only diagnostic.</summary>
    private async Task<T> WithDeadline<T>(Task<T> call, string what)
    {
        var done = await Task.WhenAny(call, Task.Delay(2000)).ConfigureAwait(true);
        if (done != call)
        {
            _log.Warn($"[chat] {what} timed out: WebView not answering");
            return default;
        }
        return await call.ConfigureAwait(true);
    }

    /// <summary>Chat-only extras for the toolbar's "More" menu (the WebView DevTools and the
    /// browser's task manager) on preview and Debug builds. Testers on a release candidate are
    /// exactly who needs to inspect the WebView to report a bug, and so is anyone building the
    /// extension: the DEBUG arm is what keeps them around once a version drops its -rc suffix,
    /// which is when they silently disappeared. A stable Marketplace build, which is neither, hides
    /// them unless the user opts in from Options: a chat that renders wrongly or stops taking input
    /// can only be diagnosed from the browser console, and that happens on stable builds too.
    /// (Info is shared, so it lives on the base; the CLI returns none.)</summary>
    public override IEnumerable<ButtonAction> MoreMenuActions
    {
        get
        {
#if DEBUG
            const bool devBuild = true;
#else
            const bool devBuild = false;
#endif
            if (BuildInfo.IsPreRelease || devBuild || AgentsOptions.Chat.ShowWebViewDevEntries)
            {
                yield return new ButtonAction("WebView DevTools", () => _bridge?.OpenDevTools(), "DevTools");
                yield return new ButtonAction("WebView task manager", () => WebView.OpenTaskManager(), "TaskManager");
            }
        }
    }

    // Resolved per line, not captured: Entry (and its PaneId) is injected after construction.
    // Assigned in the constructor because a field initializer can't reach an instance member.
    private readonly OutputWindowLogger _log;
    private ClaudeClient _client;
    private WebViewBridge _bridge;
    private WebViewMessageHandler _handler;
    private SessionChanges _changes;
    private System.Threading.Timer _changesPush;
    // Session id we've already tried to auto-title, so we ask the CLI only once.
    private string _titledSessionId;
    private bool _initialized;
    // task_id to the tool call that launched it, from task_started; per process.
    private readonly Dictionary<string, string> _taskToolUseIds = new(StringComparer.Ordinal);
    // task_id to the file a background shell writes its output to, for "Open full output". Kept
    // past the task's end: the file stays, and a detail left open can still ask for it. UI thread.
    private readonly Dictionary<string, string> _taskOutputPaths = new(StringComparer.Ordinal);
    // The last background task list sent, re-sent when a listed task's task_started arrives late.
    private Contracts.BackgroundTaskDto[] _backgroundTasks = [];
    // The three axes of "what is this pane doing". Independent on purpose: a turn can end while
    // background agents keep running, and a permission can be pending while they do. Written only
    // through the properties below, so no caller has to remember to tell anyone.
    private bool _hasBackgroundTasks;
    private bool _turnInFlight;
    private bool _awaitingPermission;

    /// <summary>True while background agents run. They outlive the turn's own `result`, which is
    /// why the "turn finished" notification waits for this to empty.</summary>
    private bool HasBackgroundTasks
    {
        get => _hasBackgroundTasks;
        set { if (_hasBackgroundTasks != value) { _hasBackgroundTasks = value; ApplyActivityToPower(); } }
    }

    /// <summary>True between the CLI's first status for a turn and its `result`. Also keeps
    /// Options → Apply from re-rendering the transcript mid-turn, which would drop the reply still
    /// being streamed.</summary>
    private bool TurnInFlight
    {
        get => _turnInFlight;
        set { if (_turnInFlight != value) { _turnInFlight = value; ApplyActivityToPower(); } }
    }

    /// <summary>True while the CLI is blocked on a can_use_tool answer. Several can be pending at
    /// once, so this is recomputed from the client rather than toggled.</summary>
    private bool AwaitingPermission
    {
        get => _awaitingPermission;
        set { if (_awaitingPermission != value) { _awaitingPermission = value; ApplyActivityToPower(); } }
    }

    /// <summary>Whether claude.exe is computing for this pane right now.
    /// <para>Deliberately NOT gated on the prevent-sleep option: that is one consumer's policy, and
    /// baking it in here would make the fact useless to anyone else.</para></summary>
    internal bool IsWorking => (TurnInFlight || HasBackgroundTasks) && !AwaitingPermission;

    /// <summary>Whatever the old process was doing, nobody will ever report the end of it. Called
    /// where a respawn is DECIDED, not where the new process starts: a start that throws produces
    /// no event at all.</summary>
    private void AbandonTurnState()
    {
        TurnInFlight = false;
        HasBackgroundTasks = false;
        AwaitingPermission = false;
    }
    // Bumped by every transcript load, so a read that outlives its pick can tell and drop its answer.
    private int _loadGeneration;

    // When set (by PaneLauncher before the pane loads), this pane opens ON this
    // session instead of a fresh one, used to land a fork in its own pane.
    private string _startupSessionId;

    // What to put in the composer once the pane loads: a fork's forked-at message, or what a
    // context-menu entry had for a chat that was not open yet.
    private Contracts.SetComposerNotification _startupComposer;
    // The page said webview_ready before the client existed. It says it once, and a restored or
    // forked pane reads its session first, so on a busy thread pool the page wins that race.
    private bool _pageReadyEarly;

    /// <summary>Make this pane start resumed on <paramref name="sessionId"/> rather
    /// than fresh, filling the composer with <paramref name="composer"/>.
    /// Must be called before the pane's Loaded fires (PaneLauncher does this right
    /// after creating the window, like AssignPaneId).</summary>
    internal void SetStartupSession(string sessionId, Contracts.SetComposerNotification composer)
    {
        _startupSessionId = sessionId;
        _startupComposer = composer;
    }

    public ChatPaneControl()
    {
        _log = OutputWindowLogger.For("chat", () => Entry?.PaneId ?? 0);
        InitializeComponent();
        // Upgrades WebView's logger from OutputWindowLogger.Global (set at its own XAML-driven,
        // parameterless construction) to this pane's tagged one, so its window-tracking lines
        // read [chat#N] like everything else this pane logs.
        WebView.Log = _log;
        Loaded += OnLoaded;
        Unloaded += OnUnloaded;
        WebView.HostKeyPressed += OnHostKeyPressed;
        WebView.HostFilesDropped += OnHostFilesDropped;
        // Clicking into the chat is the user answering the attention notice, so take it down.
        // Composition rendering is what makes this possible: the control lives in the WPF tree,
        // so mouse events reach us.
        WebView.PreviewMouseDown += OnWebViewClicked;
        AgentsOptions.ViewModeChanged += OnViewModeChanged;
        CliSettingsStore.KeyChanged += OnCliUserSettingChanged;
    }

    /// <summary>The user clicked into this pane: whatever InfoBar or toast was calling them here
    /// has done its job.</summary>
    private void OnWebViewClicked(object sender, MouseButtonEventArgs e)
        => PaneAttentionService.Clear(Entry);

    /// <summary>A key <see cref="ChatWebView"/> claimed because composition rendering drops it:
    /// hand it to the page, which acts on whatever it has focused. Dropped silently before the
    /// bridge is up: there is nothing focused to act on yet.</summary>
    private void OnHostKeyPressed(Contracts.HostKeyNotification key)
        => _bridge?.Send(BridgeMessages.ToWebView.Ui.HostKey, key);

    /// <summary>WPF hands over paths, so the bytes are read here; the page then applies the upload
    /// allow-list, which is why the host has no copy of it.</summary>
    private void OnHostFilesDropped(string[] paths)
    {
        if (_bridge == null) { return; }
        var files = new List<Contracts.DroppedFile>();
        foreach (var path in paths)
        {
            try
            {
                // A dropped folder: skip it rather than fail the whole drop.
                if (!System.IO.File.Exists(path)) { continue; }
                files.Add(new Contracts.DroppedFile
                {
                    Name = System.IO.Path.GetFileName(path),
                    Base64 = Convert.ToBase64String(System.IO.File.ReadAllBytes(path)),
                    MediaType = Helpers.MimeTypes.Of(path),
                });
            }
            catch (Exception ex)
            {
                _log.Warn($"[chat] dropped file '{path}' could not be read: {ex.Message}");
            }
        }
        if (files.Count > 0)
        {
            _bridge.Send(BridgeMessages.ToWebView.Ui.FilesDropped,
                         new Contracts.FilesDroppedNotification { Files = [.. files] });
        }
    }

    private void OnLoaded(object sender, RoutedEventArgs e)
        => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            if (_initialized) { return; }
            _initialized = true;

            _log.Info("load: OnLoaded start");

            _bridge = new WebViewBridge(WebView, Dispatcher, _log);
            // Before the page can load, not in EnsureClient: a message with no subscriber is lost.
            _bridge.MessageReceived += OnBridgeMessage;
            // The agents drawer names its root after the session: queued until the page is ready.
            SessionTitleChanged += OnSessionTitleChanged;
            SendSessionTitle();

            using (OutputWindowLogger.Global.PerfSpan("WebView.Init"))
            {
                await _bridge.InitAsync();
            }

            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            // StatusPanel is hidden later, on the webview_ready signal (OnBridgeMessage),
            // so it covers the blank WebView until the chat has actually painted.
            SendTheme();
            // Re-push the caption: RegisterInstance runs before VS wires IVsWindowFrame, so the earlier set can no-op.
            RepushCaption();
            Entry.SetComposerAction = ApplyComposer;

            AgentsOptions.Applied += OnOptionsApplied;
            VSColorTheme.ThemeChanged += OnVsThemeChanged;

            // Track active editor file + selection for the context badge / <ide_*> prompt tags.
            // SubscribeToEditorEvents is owned by McpServerHost.Start: we just hook the event here.
            IdeContextService.Instance.ContextChanged += OnEditorContextChanged;

            // Workdir was resolved (solution vs home) once by PaneLauncher and lives on the entry.
            await InitAsync();
        }).FileAndForget(nameof(ChatPaneControl));

    private void OnSessionTitleChanged(object sender, EventArgs e) => SendSessionTitle();

    private void SendSessionTitle()
        => _bridge?.Send(BridgeMessages.ToWebView.Chat.SessionTitle,
                         new Contracts.SessionTitleNotification { Title = SessionTitle });

    /// <summary>Kind-specific release (the base handles _disposed guard, solution-events
    /// unadvise, and the registry drop). Unhook the theme + static Options subscriptions and
    /// dispose the client and the WebView. The IdeContextService singleton is owned by the package
    /// (McpServerHost lifetime): only unhook our handler, don't dispose it.</summary>
    protected override void DisposeCore()
    {
        SessionTitleChanged -= OnSessionTitleChanged;
        VSColorTheme.ThemeChanged -= OnVsThemeChanged;
        AgentsOptions.Applied -= OnOptionsApplied;
        AgentsOptions.ViewModeChanged -= OnViewModeChanged;
        CliSettingsStore.KeyChanged -= OnCliUserSettingChanged;
        ClaudeUpdate.Started -= OnClaudeUpdateStarted;
        ClaudeUpdate.Completed -= OnClaudeUpdateCompleted;
        WebView.HostKeyPressed -= OnHostKeyPressed;
        WebView.HostFilesDropped -= OnHostFilesDropped;
        WebView.PreviewMouseDown -= OnWebViewClicked;
        // Before the bridge disposes the control: the main window's HwndSource outlives every
        // pane, and would otherwise keep WebView's window-tracking hook (and WebView itself) alive.
        WebView.ReleaseWindowTracking();
        IdeContextService.Instance.ContextChanged -= OnEditorContextChanged;
        if (_changes is not null) { _changes.Set.Changed -= OnChangesChanged; }
        _changesPush?.Dispose();
        // Before the list is disposed: the reviews it started in the editor end with it.
        if (_changes is not null) { Ide.Changes.ReviewRegistry.Instance.Unregister(_changes); }
        _changes?.Dispose();
        _handler?.Dispose();
        // Detach the client events before disposing: an event still in flight (a final
        // stdout line as the process closes) would otherwise reach this disposed control.
        if (_client != null) { DetachClientEvents(_client); }
        _client?.Dispose();
        // Last: the bridge tears down the WebView2, and anything above may still post to it.
        if (_bridge != null) { _bridge.MessageReceived -= OnBridgeMessage; }
        _bridge?.Dispose();
        // Nulled so the `_bridge?.` sends elsewhere no-op, NOT as the teardown signal: this only
        // happens at the end of DisposeCore, while `_disposed` is already true on entry. Work that
        // resumes after an await asks that one: a null bridge also means "the WebView has not been
        // built yet", which is a different thing (see ShowFind, HandleEscape).
        _bridge = null;
    }

    private void OnEditorContextChanged(EditorContext ctx)
        // Empty FilePath = no active editor context (the WebView clears its badge on
        // falsy filePath). Strings stay non-null so the DTO's `string` type is honest.
        => _bridge?.Send(BridgeMessages.ToWebView.Ide.SelectionChanged, ctx == null
            ? new Contracts.IdeContextNotification { FilePath = "", FileName = "" }
            : new Contracts.IdeContextNotification
            {
                FilePath = ctx.FilePath ?? "",
                FileName = ctx.FileName ?? "",
                HasSelection = ctx.HasSelection,
                StartLine = ctx.StartLine,
                EndLine = ctx.EndLine,
            });

    private void OnVsThemeChanged(ThemeChangedEventArgs e) => Dispatcher.Invoke(SendTheme);

    private void SendTheme()
    {
        ThreadHelper.ThrowIfNotOnUIThread();
        try { _bridge?.InjectTheme(VsThemeReader.IsDark()); } catch (Exception ex) { _log.LogException("SendTheme", ex); }
    }

    /// <summary>A chat changed remoteControlAtStartup. Chats of the same profile only move their
    /// switch: the setting is for new sessions, so nobody's Remote Control is touched.</summary>
    private void OnCliUserSettingChanged(string path, string key, JToken value)
    {
        if (key != RemoteControlStartup.SettingKey
            || !string.Equals(path, Entry.ClaudePaths.SettingsFile, StringComparison.OrdinalIgnoreCase)) { return; }
        _ = Dispatcher.BeginInvoke(new Action(() =>
            _bridge?.Send(BridgeMessages.ToWebView.Cli.RemoteControlAtStartupChanged,
                new Contracts.RemoteControlAtStartupChangedNotification { Value = value.Value<bool>() })));
    }

    /// <summary>A chat's / menu changed View mode. Only the setting goes out: the WebView re-folds
    /// the rows it already holds, so unlike Options → Apply there is nothing to re-read.</summary>
    private void OnViewModeChanged() =>
        _bridge?.Send(BridgeMessages.ToWebView.Ui.VsSettings, PaneVsOptions());

    /// <summary>Options → Apply. Send vs_settings (updates state.ui: font size, sticky, …)
    /// and re-render the transcript from history so the already-rendered messages/tool-rows
    /// pick up the new UI options (e.g. the "Open diff in VS" button). This only refreshes
    /// the WebView: it does NOT touch CLI state (model/mode/toggles) or respawn the CLI.</summary>
    private void OnOptionsApplied()
    {
        var opts = PaneVsOptions();
        _bridge?.Send(BridgeMessages.ToWebView.Ui.VsSettings, opts);

        // The one explicit call left: here the OPTION changed, not the pane's activity, so no
        // setter fires. Before the early returns below: unticking must free the machine now
        // rather than at the next turn boundary.
        ApplyActivityToPower();

        // Say so when the setting was just changed and this session cannot follow it: the option is
        // read by claude.exe at startup. Without the notice the checkbox looks broken: ticked in
        // Options, and no Rewind in the menu.
        if (_client != null && AgentsOptions.Chat.FileCheckpoints != opts.FileCheckpoints)
        {
            _bridge?.Send(BridgeMessages.ToWebView.Chat.Notice, new Contracts.NoticeNotification
            {
                Key = "filecheckpoints",
                Severity = Contracts.NoticeVariantDto.Info,
                Message = opts.FileCheckpoints
                    ? "File checkpoints stay on for this chat; turning them off applies to the next one you open."
                    : "File checkpoints are off for this chat; open a new one to start keeping them.",
                Position = Contracts.NoticePositionDto.Top,
            });
        }

        var sid = _client?.SessionId;
        if (string.IsNullOrEmpty(sid)) { return; }

        // Mid-turn the re-render would be destructive: the reply being streamed is not in the
        // .jsonl yet, so Cleared drops it and the page read back is the transcript as it stood
        // before the turn: the running turn disappears from the chat while the CLI is still
        // working on it. The options above are already applied; the rows rendered so far keep
        // the previous ones until the next re-render.
        if (TurnInFlight)
        {
            _log.Debug(() => $"[chat] options applied mid-turn on {sid}: settings only, transcript left alone");
            return;
        }

        // Reload the transcript into the WebView only; do NOT call ResumeSessionAsync: re-rendering
        // UI options needs no respawn, and respawning here is not safe.
        // Same generation counter as LoadSession: a session picked while this read is in flight
        // must win, or the options re-render paints the previous session over the chosen one.
        var generation = ++_loadGeneration;
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            try
            {
                var page = await Task.Run(() => Sessions.ReadHistoryRaw(sid, SessionManager.HistoryBatchSize, -1, out _));
                await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
                if (generation != _loadGeneration || _disposed) { return; }
                // Re-checked, not just checked above: the read gave a turn time to start, and that
                // is exactly what the guard is for.
                if (TurnInFlight)
                {
                    _log.Debug(() => $"[chat] turn started while reading {sid}: transcript left alone");
                    return;
                }
                _bridge?.Send(BridgeMessages.ToWebView.Chat.Cleared,
                              new Contracts.ClearedNotification { SameSession = true });
                SendHistoryPage(page, sid);
            }
            catch (Exception ex)
            {
                _log.LogException($"[chat] options re-render {sid}", ex);
            }
        });
    }

    private async Task InitAsync()
    {
        var workDir = Entry.WorkingDirectory;
        using var _ = OutputWindowLogger.Global.PerfSpan($"InitAsync({workDir})");

        // Every "New Chat" pane starts FRESH (else N panes share one conversation). Exception: a
        // forked or workspace-restored pane: _startupSessionId points at the JSONL to resume
        // (set by SetStartupSession before load). Model isn't decided here: client-first, the CLI's
        // own system/init reports it (fresh pane picks the CLI default; resume re-emits the
        // session's model) and the gate ships it to the WebView. Permission mode comes from OUR
        // Options page (the CLI doesn't restore it from --resume), null when that leaves it to
        // the CLI.
        var allowBypass = AgentsOptions.Chat.AllowDangerouslySkipPermissions;
        var permMode = PermissionMode.FromInitial(AgentsOptions.Chat.InitialPermissionMode, allowBypass);
        // Resuming (auto-resume or fork)? Read the session ONCE now so the respawn's --permission-mode
        // matches what the user last had. The transcript/title from the same read are seeded after
        // Cleared, below.
        var restoreState = !string.IsNullOrEmpty(_startupSessionId);
        SessionManager.HistoryPage resumePage = null;
        SessionInfo resumeInfo = null;
        if (restoreState)
        {
            // Off the UI thread: this reads and scans the session's .jsonl, which on a long
            // session is disk work the dispatcher shouldn't be holding.
            var sessionId = _startupSessionId;
            (permMode, resumePage, resumeInfo) = await Task.Run(() => ReadSessionState(sessionId));
        }

        // Everything below talks to the WebView and the client, so it belongs on the UI thread.
        await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();

        // Closed while the read above was in flight. Bail rather than guard each call below with
        // ?.: the tail of this method starts a claude.exe, and it would start one for a pane
        // nobody can see.
        if (_disposed) { _log.Debug(() => "load: pane closed mid-read: init abandoned"); return; }

        _bridge.Send(BridgeMessages.ToWebView.Chat.Cleared, null);
        _log.Info($"load: InitAsync sessionId={_startupSessionId ?? "(none)"} (mode={permMode ?? "cli default"})");

        // Before the history, never after: those rows shorten their paths against the working
        // directory, and a row drawn without one keeps the absolute path it was born with. This
        // is why ui_init no longer waits for the CLI: permMode below is what we pass via
        // --permission-mode (the CLI doesn't report it), and the rest of the CLI's state follows
        // on cli_state when StartupAsync has gathered it, seconds later, enabling the toolbar.
        // Seed the resumed session's transcript + title (after Cleared, from the read above).
        // SendHistoryPage → LoadPromptHistory read the entry's constant workdir, so this works even
        // though _client doesn't exist yet on the resume-path.
        SendUiInit();
        if (restoreState)
        {
            SendHistoryPage(resumePage, _startupSessionId);
            SetSessionTitle(resumeInfo?.CustomTitle ?? resumeInfo?.AiTitle ?? resumeInfo?.LastPrompt);
        }

        // claude.exe must be installed (native / WinGet / npm). Missing → show the same "not
        // installed" panel as the CLI pane instead of throwing when the transport spawns a null exe.
        if (ClaudeInstall.ResolveExecutable() == null)
        {
            _log.Warn("[chat] claude.exe not found: showing 'not installed' panel");
            Content = ClaudeInstall.BuildMissingPanel();
            return;
        }

        EnsureClient();
        // Start the MCP server and pass its port (via CLAUDE_CODE_SSE_PORT) so this chat's claude
        // connects to THIS VS's server directly. Idempotent: returns the running port if already up.
        var ssePort = Mcp.McpServerHost.Instance.EnsureStarted();
        // Start the CLI now (not lazily on first prompt) so its `initialize` runs
        // and the model catalogue / slash commands reach the UI as soon as the pane opens.
        await _client.StartAsync(new ClientOptions
        {
            WorkingDirectory = workDir,
            // Fork: we already wrote the <newId>.jsonl on disk, so --resume loads it.
            // (--session-id would try to CREATE that id and the CLI rejects it as
            // "already in use".) A fresh pane passes neither.
            ResumeSessionId = _startupSessionId,
            InitialPermissionMode = permMode,
            AllowBypassPermissions = allowBypass,
            // Read here rather than in ClaudeClient: the client is given its settings, it does not
            // go looking for them, and this one is fixed for the life of the process anyway.
            FileCheckpoints = AgentsOptions.Chat.FileCheckpoints,
            SsePort = ssePort,
            Env = Entry.Profile.Env,
        });
        // After the client has started: whether file history is on is read from its options.
        _changes?.BeginSession(_startupSessionId, resume: restoreState);
        if (_pageReadyEarly) { OnPageReady(); }

        // A fork's forked-at message, or a prompt from the editor context menu. Not gated on
        // restoreState: the context menu opens a fresh pane, with a prompt but no session, which
        // is also what tells the two apart, a fork always brings the session it forked.
        if (_startupComposer != null && (!string.IsNullOrEmpty(_startupComposer.Text) || _startupComposer.Mentions?.Length > 0))
        {
            _startupComposer.EnableIdeContext &= !restoreState;
            ApplyComposer(_startupComposer);
        }

        // Detached from the startup path on purpose: it is a network call, and the chat must open
        // at the same speed whether the registry answers in 50ms, in five seconds, or never.
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            var update = await Core.Client.ClaudeUpdate.CheckAsync();
            if (update == null) { return; }

            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_disposed) { return; }
            // From here this pane holds the row, so it follows any run: one started from the menu
            // or from another pane must not leave a live Update button over an update under way.
            ClaudeUpdate.Started += OnClaudeUpdateStarted;
            ClaudeUpdate.Completed += OnClaudeUpdateCompleted;
            // A run already under way has fired Started before this pane was listening: show
            // where it stands, not an Update button over it.
            if (ClaudeUpdate.IsRunning)
            {
                SendCliUpdateNotice(Contracts.NoticeVariantDto.Info, ClaudeUpdate.RunningMessage, null, null);
                return;
            }
            // Info, not warning: nothing is wrong and nothing is blocked; a newer release
            // exists, which is worth saying once and colouring like a fact.
            SendCliUpdateNotice(
                Contracts.NoticeVariantDto.Info,
                ClaudeUpdate.AvailableChatMessage(update.Value.Latest, update.Value.Local),
                "Update",
                BridgeMessages.FromWebView.Cli.UpdateInstall);
        });

        // Its own task, not after the CLI's: each check waits up to five seconds, and neither
        // notice should wait for the other's.
        ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            var update = await Core.ExtensionUpdate.CheckAsync();
            if (update is null) { return; }

            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_disposed) { return; }
            // Sticky for the same reason as the CLI's row. No progress rows after it: the install
            // is VS's own, at exit, and nothing here can follow it.
            _bridge?.Send(BridgeMessages.ToWebView.Chat.Notice, new Contracts.NoticeNotification
            {
                Key = "ext-update",
                Severity = Contracts.NoticeVariantDto.Info,
                Sticky = true,
                Message = Core.ExtensionUpdate.AvailableChatMessage(update.Value.Latest, update.Value.Local),
                Position = Contracts.NoticePositionDto.Top,
                ActionLabel = "Update",
                ActionMessage = BridgeMessages.FromWebView.Open.ExtensionUpdates,
            });
        });
    }

    /// <summary>The one row about the CLI's version: "is available", then "updating", then the
    /// outcome, each replacing the last under the same key.
    /// <para>Sticky every time: the chat may be opened and left alone, an update takes minutes,
    /// and a row that fades after a few seconds is easy to miss entirely.</para></summary>
    private void SendCliUpdateNotice(Contracts.NoticeVariantDto severity, string message, string actionLabel, string actionMessage)
        => _bridge?.Send(BridgeMessages.ToWebView.Chat.Notice, new Contracts.NoticeNotification
        {
            Key = "cli-update",
            Severity = severity,
            Sticky = true,
            Message = message,
            Position = Contracts.NoticePositionDto.Top,
            ActionLabel = actionLabel,
            ActionMessage = actionMessage,
        });

    private void OnClaudeUpdateStarted()
        => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_disposed) { return; }
            SendCliUpdateNotice(Contracts.NoticeVariantDto.Info, ClaudeUpdate.RunningMessage, null, null);
        }).FileAndForget(nameof(ChatPaneControl));

    private void OnClaudeUpdateCompleted(ClaudeUpdateResult result)
        => ThreadHelper.JoinableTaskFactory.RunAsync(async () =>
        {
            await ThreadHelper.JoinableTaskFactory.SwitchToMainThreadAsync();
            if (_disposed) { return; }
            var failed = result.Outcome == ClaudeUpdateOutcome.Failed;
            SendCliUpdateNotice(
                result.Outcome switch
                {
                    ClaudeUpdateOutcome.Updated => Contracts.NoticeVariantDto.Success,
                    ClaudeUpdateOutcome.Failed or ClaudeUpdateOutcome.StillRunning => Contracts.NoticeVariantDto.Warning,
                    _ => Contracts.NoticeVariantDto.Info,
                },
                result.Message,
                failed ? "View logs" : null,
                failed ? BridgeMessages.FromWebView.Open.IdeOutputWindow : null);
        }).FileAndForget(nameof(ChatPaneControl));

    /// <summary>Fills or adds to the composer. <c>EnableIdeContext</c> also re-opens the
    /// IDE-context eye: a prompt picked from the editor context menu is about the file it came
    /// from, and with the eye shut the CLI is never told which file that is.</summary>
    private void ApplyComposer(Contracts.SetComposerNotification composer)
        => Dispatcher.Invoke(() =>
        {
            if (composer.EnableIdeContext && Entry?.Options.SendSelection == false)
            {
                Entry.Options.SendSelection = true;
                IdeContextService.Instance.ResendCurrentContext();
            }
            _bridge?.Send(BridgeMessages.ToWebView.Ui.SetComposer, composer);
        });

    /// <summary>Creates the single ClaudeClient instance on demand (once per tool window lifetime).</summary>
    private void EnsureClient()
    {
        if (_client != null) { return; }

        _client = new ClaudeClient(_log)
        {
            // IDE tools exposed as in-process SDK MCP server (mcp_set_servers after init).
            // Name must be "vs", NOT "ide": the CLI reserves "ide" for its own internal
            // integration and does not surface those tools to the model; a custom name
            // makes all our tools appear as mcp__vs__* (openFile, getCurrentSelection, …).
            SdkMcpServerName = "vs",
            McpMessageHandler = json => Mcp.McpServerHost.Instance.ServeMcpMessageAsync(json)
        };
        AttachClientEvents(_client);
        _changes = new SessionChanges(PaneClaudePaths, Entry.WorkingDirectory, new SessionChangesOptions
        {
            FileCheckpoints = () => _client is not null && _client.FileCheckpoints,
            TrackCommands = () => TracksCommands,
            PrepareFile = SaveBeforeCopyAsync,
            OpenNext = () => AgentsOptions.Chat.OpenNextAfterReview,
            // The number the tab shows ("Chat 5"), not VS's own id for the pane, which starts at 0 and counts each kind apart.
            PaneNumber = () => Entry?.SeqNo ?? 0,
        }, _log);
        _changes.Set.Changed += OnChangesChanged;
        Ide.Changes.ReviewRegistry.Instance.Register(_changes);
        _handler = new WebViewMessageHandler(_bridge, _client, Entry, _log,
            taskId => _taskOutputPaths.TryGetValue(taskId, out var path) ? path : null, _changes);
        // The status bar reads usage from this pane's process instead of starting one of its own. Null
        // before init has answered, or when get_usage fails: an error must not read as "no limits".
        Entry.FetchUsageAction = async () =>
        {
            var client = _client;
            if (client?.Account == null) { return null; }
            var raw = await client.GetUsageAsync();
            return raw == null ? null : Core.Usage.UsageMapper.Build(raw, Core.Usage.UsageMapper.ToAccountDto(client.Account));
        };
    }

    private void OnBridgeMessage(string type, JObject data, int? id)
    {
        switch (type)
        {
            // Held until the client has started: ready enables the toolbar, whose actions need it.
            case BridgeMessages.FromWebView.Ui.Ready:
                if (_client == null) { _pageReadyEarly = true; }
                else { OnPageReady(); }
                break;

            // Everything else is chat protocol: hand it to the message handler.
            default:
                _handler?.Handle(type, data, id);
                break;
        }
    }

    /// <summary>App painted its first frame: hide the native "Initializing…" placeholder (it
    /// covered the blank WebView until now) and mark the pane ready so the toolbar enables
    /// New session / History.</summary>
    private void OnPageReady()
    {
        StatusPanel.Visibility = Visibility.Collapsed;
        SetReady(true);
        // First open: focus the composer now, not earlier. A ui_focus_input sent during
        // startup lands before the bundle has mounted cv-prompt, so the textarea it looks
        // for isn't there yet and the call is a no-op, which is why the pane opened
        // needing a click. Later activations work because they come from a frame change,
        // long after this. Only on the pane that VS considers active, so opening a second
        // chat in the background doesn't steal focus from the one being used.
        if (Pane?.IsActiveFrame() == true) { FocusInput(); }
        // Name this pane's page after the pane. The browser's task manager labels each row
        // with the document title, and every chat ships the same index.html, so without
        // this they all read "cv4vs Agents" and none of them says which pane it is.
        _bridge?.SetDocumentTitle(Entry?.Title);
        // Seed the IDE-context badge with the already-open editor: we only subscribe to
        // future ContextChanged events, so without this the badge stays empty until the
        // first editor click. Force a snapshot emit now that the WebView can receive it.
        IdeContextService.Instance.ResendCurrentContext();
    }

}
