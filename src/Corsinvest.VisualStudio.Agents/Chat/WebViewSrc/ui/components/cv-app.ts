/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import { LitElement, html, nothing } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import ChevronDown16Regular from '@fluentui/svg-icons/icons/chevron_down_16_regular.svg';
import './cv-remote-card';
import { bridge } from '../../core/bridge';
import { Msg } from '../../core/bridge-messages';
import { fetchSubagent, fetchSubagentList, fetchCompactSummary } from '../../core/lazy';
import { logger } from '../../core/logger';
import { refreshCompactPoint } from '../../core/compact-point';
import { Transcript, applyToolResult, closeOpenTools } from '../../core/transcript';
import { clearMarkdownCache } from '../../core/markdown';
import { buildGroups, isPending, pendingLast } from '../../core/exchanges';
import { openRewindDialog } from '../../core/dialog-host';
import { hasOpenDialog } from '../../core/dialog-focus';
import { cleanMessageOnlyText, parseIdeContextTags } from '../../core/ide';
import './cv-notice-stack';
import type { CvNoticeStack } from './cv-notice-stack';
import './cv-welcome';
import './cv-prompt';
import './cv-message';
import { renderActionsRow, type TurnMetrics } from '../helpers/actions-row';
import { cacheResumeNote } from '../helpers/format';
import './cv-thinking';
import './cv-fold-row';
// Dialogs are created on demand by core/dialog-host (which must not import ui/),
// so register their custom elements here in the UI layer.
import './cv-usage-dialog';
import './cv-stats-dialog';
import './cv-context-dialog';
import './cv-plugin-manager';
import './cv-rewind-dialog';
import './cv-lightbox';
import './cv-permission-banner';
import './cv-spinner';
import './cv-tool-row';
import {
    layoutView,
    renderEntry,
    renderSteps,
    type EntryContext,
    type StepsContext,
} from './cv-transcript';
import './cv-agents-view';
import './cv-side-drawer';
import './cv-side-question';
import type { CvSideQuestion } from './cv-side-question';
import type { AgentDetail, CvAgentsView } from './cv-agents-view';
import type { CvSideDrawer, DrawerTab } from './cv-side-drawer';
import type { AgentOpenDetail } from './cv-tool-row';
import {
    agentCounts,
    buildAgentRows,
    DebouncedReads,
    detailRefreshTargets,
    detailStackDiff,
    levelAttach,
    mergeAgentSteps,
    pageBackUntil,
    pillState,
    replyTarget,
    shellTaskRows,
    settleShells,
    shellEndStatus,
    topLevelToolId,
    type AgentOutcome,
    type AgentRef,
    type AgentRow,
    type ShellTaskRow,
    type DoneShellRow,
} from '../../core/agents-panel';
import { state as appState } from '../../core/state';
import { StateSubscriptions } from '../../core/state-subscriptions';
import type {
    SubagentTask,
    UiEntry,
    UiToolEntry,
    UiImage,
    UiFile,
    RewindPoint,
    UiUserEntry,
    UiAssistantEntry,
    UiThinkingEntry,
    UiCompactEntry,
    UiSlashResultEntry,
    PromptsGoneNotification,
    UiRemoteControlEntry,
    SubagentStartedNotification,
    SubagentProgressNotification,
    SubagentEndedNotification,
    SubagentUpdatedNotification,
    BackgroundTasksNotification,
    CompactedNotification,
    EvictMessagesNotification,
    StatusNotification,
    ToolResultNotification,
    ModelChangedNotification,
    AssistantTextDeltaNotification,
    ThinkingDeltaNotification,
    ThinkingEndedNotification,
    ToolProgressNotification,
    AssistantTextNotification,
    ExchangeEndedNotification,
    CliErrorNotification,
    UserTextEcho,
    ToolPermissionNotification,
    HistoryEventDto,
    HistoryLoadedNotification,
    NoticeNotification,
    SetSideQuestionDraftNotification,
    CliExitedNotification,
    RemoteControlNotification,
    SessionTitleNotification,
    ClearedNotification,
    AgentRunTotalsDto,
    ViewMode,
} from '../../core/types';
import { takeReplay } from '../../core/sent-prompts';
import { pendingPrompts, type ReplayAction } from '../../core/pending-prompts';
import { EMPTY } from '../../core/types';
/** Past ClaudeClient's five minutes for side_question: the host's timeout is the one to report. */
const SIDE_QUESTION_TIMEOUT_MS = 330_000;
import { CancelPromptReq, GetHistoryReq, SideQuestionReq } from '../../core/request-types';
import {
    acceptsAnswer,
    appendQuote,
    drawerTabState,
    EMPTY_SIDE,
    historyOf,
    rejectionItem,
    stoppedItem,
    type SideItem,
    type SideQuestionState,
} from '../../core/side-question';
import { cacheState, modelLabel } from '../../core/ai-models';
import { turnErrorLabel, turnErrorDetail, isUserAbort } from '../../core/turn-errors';
import { parseLocalCommandOutput } from '../../core/slash-commands';

let _entryIdSeq = 0;

/** Upper bound on the history pages one "Show in chat" will pull in looking for a row. */
const REVEAL_MAX_PAGES = 100;
const REVEAL_SETTLE_TRIES = 100;
/** Matches the cv-flash animation in chat.css. */
const FLASH_MS = 1800;
/** How long a revealed row is held in the middle of the list while the pages around it settle. */
const PIN_MS = 3000;

/** Notice key for the "CLI process exited" row, so a restart clears exactly that one. */
const CLI_EXITED_KEY = 'cli-exited';
const REMOTE_CONTROL_ERROR_KEY = 'remote-control-error';
/** Older pages _fillIfUnscrollable may pull in on its own before waiting for the user to ask. */
const AUTO_FILL_MAX_PAGES = 3;

/**
 * Root component. Owns the chat entry list and wires the bridge messages
 * that produce or update entries (`user_text`, `text`, `text_delta`,
 * `tool_use`, `tool_result`, `tool_progress`, `result`, `error`,
 * `clear`, `history`).
 */
@customElement('cv-app')
export class CvApp extends LitElement {
    /** Owns the transcript. Deliberately not reactive: _mutate() is the one place that tells
     *  Lit something changed, so there is no second path that can forget to. */
    private _transcript = new Transcript();
    /** The only thing Lit watches for a transcript change. Lit re-renders on a reactive property
     *  it sees change by identity, and the tree lives in a plain object it cannot see into, so
     *  _mutate() bumps this instead. A counter and not a flag: Lit compares the value from
     *  before the batch with the one after, so two invalidations in the same microtask would
     *  toggle a boolean back to where it started and the render would be skipped. */
    @state() private _rev = 0;
    /** Groups for the current tree, keyed by the array they were built from and the queued set
     *  that decided which user messages were allowed to open an exchange. */
    private _groupCache: {
        src: readonly UiEntry[];
        queued: ReadonlySet<string>;
        groups: UiEntry[][];
    } | null = null;
    /** Copy text of an exchange's actions row, keyed on the group buildGroups produced it from.
     *  Weak so a group the next rebuild drops takes its entry with it. */
    private _joinCache = new WeakMap<UiEntry[], string>();
    @state() private _subagentTasks = new Map<string, SubagentTask>();

    /** Ids the CLI last reported as running in the background. Not @state: it decides what a task
     *  is created with, and the map above is what the view renders. */
    private _backgroundTaskIds = new Set<string>();
    /** The background shell commands, for the drawer's last section. Built when the list comes:
     *  the Bash call holding the command is in the transcript before its task starts. */
    @state() private _shellTasks: ShellTaskRow[] = [];
    /** The shells that ended this session, newest first. */
    @state() private _doneShells: readonly DoneShellRow[] = [];
    /** How each task ended, by taskId, from subagent_ended: it reaches the WebView before the
     *  list that drops the shell. */
    private _taskEndStatus = new Map<string, string>();
    @state() private _isBusy = appState.isBusy;
    @state() private _status = appState.status;
    /** A permission/Ask prompt is awaiting the user → hide the "waiting" spinner
     *  (Claude isn't working, it's waiting for the user to choose). */
    @state() private _awaitingUser = appState.pendingPermission != null;
    /** Chat → View mode, mirrored so a change re-renders (appState.ui is read, not observed).
     *  Hidden rows keep their place in the DOM: the transcript renders without keys, so taking one
     *  out of the list would hand its element (open/closed state included) to the next row. */
    @state() private _viewMode: ViewMode = appState.ui.viewMode ?? 'full';
    /** Focus folds the user opened, by FoldRun.key. Per pane, never persisted. */
    @state() private _openFolds = new Set<string>();
    /** Folds opened while their run was still live: closed again when the turn settles, as the
     *  VS Code Focus view does: the user looked at work in progress, not at the finished run. */
    private _openedWhileLive = new Set<string>();
    /** The call whose permission prompt is open. Its row stays visible while tool calls are hidden:
     *  it is where what the prompt asks to run is spelled out. */
    @state() private _pendingToolUseId: string | null = appState.pendingPermission?.id ?? null;
    /** Pages _fillIfUnscrollable has pulled in since the user last asked for more; see there. */
    private _autoFillPages = 0;
    /** Observers of history pages still settling (_prependWithAnchor), so a tool-call flip can stop
     *  them re-applying a scroll position the flip has just moved. */
    private readonly _prependObservers = new Set<ResizeObserver>();

    @query('#messages') private _messagesEl!: HTMLDivElement;
    /** Whether the "jump to the latest" button is showing; see _updateJump for the hysteresis. */
    @state() private _showJump = false;
    /** Content landed below while the jump button was showing: it gets a dot until the user is
     *  back at the bottom. */
    @state() private _unseen = false;
    private _jumpRaf = 0;
    @query('#system-notices') private _systemNotices!: CvNoticeStack | null;
    @query('cv-agents-view') private _agentsPanel!: CvAgentsView | null;
    @query('cv-side-drawer') private _sideDrawer!: CvSideDrawer | null;
    /** The agents drawer. Per pane and never persisted: a reopened chat starts with it closed. */
    @state() private _agentsOpen = false;
    /** The drawer tab the user last chose; the one shown falls back to whichever exists. */
    @state() private _drawerTab: 'agents' | 'btw' = 'agents';
    @query('cv-side-question') private _sidePanel!: CvSideQuestion | null;
    @state() private _sessionTitle: string | null = null;
    /** How the agents that ended in this pane ended, by toolUseId: the live row goes with the
     *  task, and the past list does not record it. */
    private _agentOutcomes = new Map<string, AgentOutcome>();
    /** The agents the drawer's detail shows, bottom of the stack first, as it last reported. */
    @state() private _detailRefs: AgentRef[] = [];
    /** Steps of a detail agent the transcript has no Agent row for (an older page not loaded, a
     *  compact before it), read from its file alone. By agentId. */
    @state() private _detailOrphans = new Map<string, readonly UiEntry[]>();
    /** The file events behind each orphan: replayed again at graft time, when the row tells
     *  whether the agent still runs, the same way a direct merge decides it. */
    private _orphanEvents = new Map<string, HistoryEventDto[]>();
    /** Agents whose file the detail asked for: reading or read. Kept until the detail leaves them,
     *  so a repeated stack report does not read the file again. */
    private _detailRead = new Set<string>();
    /** Agent rows (by toolUseId) whose steps have streamed live. Only depth-1 agents do: a deeper
     *  one sends task events alone, and its open detail is read again on them instead. */
    private _liveStepParents = new Set<string>();
    /** Tasks (taskId and toolUseId) that ended in this session: their file is final. */
    private _endedTasks = new Set<string>();
    private readonly _detailRefresh = new DebouncedReads((agentId) =>
        this._loadAgentTranscript(agentId),
    );
    /** Reads of an agent's file in flight, by agentId: two can overlap (opening and a refresh). */
    @state() private _detailLoading = new Map<string, number>();
    private _detailCache: AgentDetail | null = null;
    /** Rows for the drawer, rebuilt only when one of the two lists they come from changes. */
    private _agentRowsCache: {
        live: SubagentTask[];
        past: typeof appState.pastSubagents;
        rows: AgentRow[];
    } | null = null;
    /** Bumped when the session goes: a list reply or retry from before is stale. */
    private _pastListGen = 0;
    private _pastListRetry = 0;

    private readonly _subs = new StateSubscriptions(this);
    /** Bridge notification handlers; the appState subscriptions live in _subs. */
    private _offs: Array<() => void> = [];
    /**
     * Currently-streaming assistant message, keyed by parent tool_use_id
     * (`''` for root). Lets a sub-agent stream concurrently with the root
     * without mixing the two; delta lookups default to `''`.
     */
    private _streamingMsgs = new Map<string, number>();
    /** Currently-streaming thinking block, keyed by parentToolUseId (same nesting rule
     *  as _streamingMsgs). Never persisted; cleared on session clear. */
    private _thinkingMsgs = new Map<string, number>();
    /** What a finished turn cost, keyed by the id of its last text block: the entry the exchange's
     *  actions row renders against. Two writers: `assistantText` files the token counts (which the
     *  JSONL keeps, so they survive a replay), `exchangeEnded` adds cost and duration (which ride
     *  `result` and are live-only). A replayed turn therefore shows its tokens and nothing else. */
    private _turnMetrics = new Map<number, TurnMetrics>();

    /** Uuids of bubbles echoed on submit but not yet handed to the CLI, mirrored from cv-prompt's
     *  queue (which keeps the payloads). A Set because renderMessage asks per bubble. */
    @state() private _queuedUuids = new Set(appState.queuedUuids);

    /** Derived, never stored: recomputed only when the tree changes identity. Holding the groups
     *  as state gave them two writers, and that is how they and the entries drifted apart.
     *  Keyed on the queued set too: a message leaving the queue opens the exchange it was held
     *  out of, and the entries array does not change identity when that happens. */
    private get _exchanges(): UiEntry[][] {
        const src = this._transcript.entries;
        const queued = this._queuedUuids;
        if (this._groupCache?.src !== src || this._groupCache.queued !== queued) {
            this._groupCache = {
                src,
                queued,
                groups: buildGroups(pendingLast(src, queued), queued),
            };
        }
        return this._groupCache.groups;
    }

    /** Every transcript change goes through here, so one place tells Lit about all of them. */
    private _mutate(fn: () => void): void {
        fn();
        this._rev++;
    }

    /**
     * Forget ids the transcript has dropped: wired to its onRemoved, so a removal cannot land
     * without this running.
     *
     * Three maps here are keyed on entry ids, and none of them belongs in Transcript: they track
     * what is still streaming and what a turn cost, none of which is about the shape of the tree.
     * What they do share is that an id leaving the tree strands them: deltas written into an entry
     * that is gone, or a Map that never shrinks. The clears at session switch and history push
     * cover the wholesale case; this is the piecemeal one.
     */
    private _dropRemovedIds(ids: readonly number[]): void {
        const gone = new Set(ids);
        for (const [parentId, id] of [...this._streamingMsgs]) {
            if (gone.has(id)) {
                this._streamingMsgs.delete(parentId);
            }
        }
        for (const [parentId, id] of [...this._thinkingMsgs]) {
            if (gone.has(id)) {
                this._thinkingMsgs.delete(parentId);
            }
        }
        for (const id of gone) {
            this._turnMetrics.delete(id);
        }
    }

    /** Same three maps, for when the whole tree goes (transcript's onCleared). */
    private _dropAllIds(): void {
        this._streamingMsgs.clear();
        this._thinkingMsgs.clear();
        this._turnMetrics.clear();
    }

    override createRenderRoot() {
        return this;
    }

    constructor() {
        super();
        this._subs.on('isBusy', (v) => {
            if (this._isBusy && !v && this._openedWhileLive.size > 0) {
                const open = new Set(this._openFolds);
                for (const k of this._openedWhileLive) {
                    open.delete(k);
                }
                this._openFolds = open;
                this._openedWhileLive.clear();
            }
            this._isBusy = v;
        });
        this._subs.on('currentSessionId', (sessionId) => {
            if (!sessionId) {
                appState.pastSubagents = [];
                return;
            }
            this._refreshPastSubagents(sessionId);
        });
        this._subs.on('queuedUuids', (v) => (this._queuedUuids = new Set(v)));
        this._subs.rerenderOn('pastSubagents', 'subagentTasks', 'sideQuestion');
        this._subs.on('status', (v) => (this._status = v));
        this._subs.on('pendingPermission', (v) => {
            this._awaitingUser = v != null;
            this._pendingToolUseId = v?.id ?? null;
        });
        // 'ui' fires on every Options → Apply and twice at start-up: only a change to this one flag
        // is news here.
        this._subs.on('ui', (v) => {
            const mode = v.viewMode ?? 'full';
            if (mode !== this._viewMode) {
                this._onViewModeChanged(mode);
            }
        });
    }

    override connectedCallback(): void {
        super.connectedCallback();
        // Wired here rather than at the field: the initializer runs before `this` is usable.
        this._transcript.onRemoved = (ids) => this._dropRemovedIds(ids);
        this._transcript.onCleared = () => this._dropAllIds();
        // Global Esc-to-stop: interrupt generation regardless of focus, so stopping
        // never depends on where the caret is. Skipped when a permission/Ask prompt
        // is open: there Esc cancels the prompt (the banner handles it, with stopPropagation).
        window.addEventListener('keydown', this._onGlobalEsc);
        // An Agent row in the chat clicked: the drawer opens on that agent.
        this.addEventListener('agent-open', this._onAgentOpen as EventListener);
        this.addEventListener('agent-show-in-chat', this._onAgentShowInChat as EventListener);
        // A compact separator's <details> opened for the first time: fetch the summary
        // (lazy, cached via the entry's `loaded` flag: collapse/re-expand doesn't refetch).
        this.addEventListener('compact-expand', this._onCompactExpand as EventListener);
        // User picked a model from the menu (cv-prompt): the "Switched to X" notice
        // fires ONLY here, never for the ui_init seed or a runtime cli_model_changed.
        this.addEventListener('model-switched', this._onModelSwitched as EventListener);
        // The cross under a pending bubble: take the prompt back from the CLI's queue.
        this.addEventListener('pending-remove', this._onPendingRemove as EventListener);
        // The toolbar chip asking for the session link back, once its notice has been dismissed
        // or the user simply wants it again.
        this.addEventListener('show-remote-link', this._onShowRemoteLink);
        // The /rewind command, which needs the transcript this component owns.
        this.addEventListener('open-rewind', this._onOpenRewind);
        this.addEventListener('open-side-question', this._onOpenSideQuestion);
        // The composer's agents pill, and the drawer's own close button.
        this.addEventListener('agents-panel-toggle', this._onAgentsPanelToggle);
        this.addEventListener('drawer-close', this._onAgentsPanelClose);

        // Session/system notices: this stack keeps the `top` ones (a per-turn notice is picked up by
        // cv-prompt's own stack listening on the same channel).
        this._offs.push(
            bridge.onNotification<NoticeNotification>(Msg.toWebView.chat.notice, (d) => {
                if (!d?.message || (d.position ?? 'top') !== 'top') {
                    return;
                }
                this._systemNotices?.push({
                    severity: d.severity ?? 'info',
                    message: d.message,
                    key: d.key ?? undefined,
                    actionLabel: d.actionLabel ?? undefined,
                    actionMessage: d.actionMessage ?? undefined,
                    sticky: !!d.sticky,
                });
            }),
        );

        // "Ask side question about reply text" from the context menu: the quote goes into the
        // side question's draft and its tab opens, nothing is asked yet.
        this._offs.push(
            bridge.onNotification<SetSideQuestionDraftNotification>(
                Msg.toWebView.ui.setSideQuestionDraft,
                (d) => {
                    if (d?.text) {
                        this.openSideQuestion(undefined, d.text);
                    }
                },
            ),
        );

        // The CLI process died: a sticky error with a "View logs" action, cleared when it restarts.
        // (An intentional exit is a respawn we triggered: session switch/resume/workdir, not a crash.)
        this._offs.push(
            bridge.onNotification<CliExitedNotification>(Msg.toWebView.cli.exited, (d) => {
                if (d?.intentional) {
                    this._systemNotices?.dismissByKey(CLI_EXITED_KEY);
                    return;
                }
                // What was waiting in the dead process's queue will never be read. It goes back
                // into the composer rather than staying on screen as if it still might.
                const lost = pendingPrompts.drain();
                if (lost.length > 0) {
                    this._mutate(() => this._transcript.removeByUuid(lost.map((p) => p.uuid)));
                    const composer = this.querySelector('cv-prompt');
                    for (const p of lost) {
                        composer?.restoreToComposer(p);
                    }
                }
                appState.queuedUuids = [];
                const code = d?.exitCode;
                this._systemNotices?.push({
                    severity: 'error',
                    message:
                        code != null && code !== 0
                            ? `Claude Code process exited (code ${code})`
                            : 'Claude Code process exited',
                    key: CLI_EXITED_KEY,
                    actionLabel: 'View logs',
                    actionMessage: Msg.fromWebView.open.ideOutputWindow,
                    sticky: true,
                });
            }),
        );
        this._offs.push(
            bridge.onNotification(Msg.toWebView.cli.started, () => {
                this._systemNotices?.dismissByKey(CLI_EXITED_KEY);
                // A new process: the old one's shells died with it (the empty list sent just before
                // filed them as done, though none ended), its task ids mean nothing to the new one,
                // and its token totals start again from zero.
                this._doneShells = [];
                this._taskEndStatus = new Map();
                appState.sessionTokens = null;
            }),
        );

        this._offs.push(
            bridge.onNotification<SessionTitleNotification>(
                Msg.toWebView.chat.sessionTitle,
                (d) => (this._sessionTitle = d?.title ?? null),
            ),
        );

        this._offs.push(
            bridge.onNotification<RemoteControlNotification>(
                Msg.toWebView.chat.remoteControl,
                (d) => this._onRemoteControl(d),
            ),
        );

        this._offs.push(
            bridge.onNotification<UserTextEcho>(Msg.toWebView.chat.userText, (data) => {
                const entry = CvApp.buildUserEntry(data);
                if (data.uuid && !data.parentToolUseId) {
                    // The replay of a prompt sent mid-turn says where the CLI read it, and
                    // whether it read it alone.
                    const isUser = entry?.role === 'user';
                    const action = pendingPrompts.onReplay(data.uuid, {
                        text: entry?.text ?? '',
                        images: isUser ? (entry.images?.length ?? 0) : 0,
                        files: isUser ? (entry.files?.length ?? 0) : 0,
                    });
                    if (action.kind !== 'ignore') {
                        this._onPendingRead(action, entry, data.timestamp ?? Date.now());
                        return;
                    }
                    // A replay of a prompt sent while idle is dropped, not merged: the bubble
                    // echoed before the send is the richer one (IDE chip, thumbnails). Only a
                    // prompt typed elsewhere (claude.ai, through Remote Control) adds a bubble.
                    if (takeReplay(data.uuid)) {
                        return;
                    }
                }
                if (!entry) {
                    return;
                }
                // Live message: use its wire time, or now as a fallback (a live turn is "now").
                if (entry.role === 'user') {
                    entry.timestamp = data.timestamp ?? Date.now();
                }
                this._appendEntry(entry, data.parentToolUseId ?? undefined);
                queueMicrotask(() => this._scrollToBottom());
            }),
        );

        this._offs.push(
            bridge.onNotification<AssistantTextNotification>(
                Msg.toWebView.chat.assistantText,
                (data) => {
                    const parentId = data?.parentToolUseId ?? '';
                    if (!parentId) {
                        pendingPrompts.onTurnProgress();
                    }
                    // Gauge tracks main-thread usage only (sub-agents would skew it).
                    if (!parentId && data?.usage) {
                        appState.contextUsage = data.usage;
                        appState.cacheAnchorMs = data.timestamp ?? Date.now();
                        appState.cacheCompactedMs = null;
                    }
                    const streamingId = this._streamingMsgs.get(parentId);
                    let entryId: number | undefined;
                    if (streamingId !== undefined) {
                        this._mutate(() =>
                            this._transcript.update<UiAssistantEntry>(streamingId, (e) => ({
                                ...e,
                                text: data?.text ?? e.text,
                                streaming: false,
                                // The final assistant notification carries the message time;
                                // live fallback = now.
                                timestamp: data?.timestamp ?? Date.now(),
                                // Only this final notification names the message: the deltas that
                                // built the entry carry no uuid, so it lands here or nowhere.
                                uuid: data?.uuid ?? e.uuid,
                                // Same: an API failure is only known once the frame arrives.
                                error: data?.error ?? e.error,
                            })),
                        );
                        entryId = streamingId;
                        this._streamingMsgs.delete(parentId);
                    } else {
                        const atBottom = this._isNearBottom();
                        const entry = CvApp.buildAssistantEntry(data);
                        entry.timestamp = data?.timestamp ?? Date.now();
                        this._appendEntry(entry, parentId);
                        entryId = entry.id;
                        if (atBottom) {
                            queueMicrotask(() => this._scrollToBottom());
                        }
                    }
                    this._seedTurnTokens(entryId, data);
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<AssistantTextDeltaNotification>(
                Msg.toWebView.chat.assistantTextDelta,
                (data) => {
                    const delta = data?.text ?? '';
                    const parentId = data?.parentToolUseId ?? '';
                    if (!parentId) {
                        pendingPrompts.onTurnProgress();
                    }
                    const streamingId = this._streamingMsgs.get(parentId);
                    if (streamingId === undefined) {
                        this._streamingMsgs.set(
                            parentId,
                            this._addText<UiAssistantEntry>(
                                { role: 'assistant', text: delta, streaming: true },
                                parentId,
                            ),
                        );
                    } else {
                        // Auto-follow only if already near the bottom.
                        const atBottom = this._isNearBottom();
                        this._mutate(() => this._transcript.appendText(streamingId, delta));
                        if (atBottom) {
                            queueMicrotask(() => this._scrollToBottomNow());
                        } else {
                            this._markUnseen();
                        }
                    }
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<ThinkingDeltaNotification>(
                Msg.toWebView.chat.thinkingDelta,
                (data) => {
                    const parentId = data?.parentToolUseId ?? '';
                    let entryId = this._thinkingMsgs.get(parentId);
                    if (entryId === undefined) {
                        entryId = this._addText<UiThinkingEntry>(
                            {
                                role: 'thinking',
                                text: '',
                                streaming: true,
                                tokens: 0,
                                startedAt: Date.now(),
                            },
                            parentId,
                        );
                        this._thinkingMsgs.set(parentId, entryId);
                    }
                    this._mutate(() =>
                        this._transcript.update<UiThinkingEntry>(entryId, (e) => {
                            const next = { ...e };
                            if (data?.text) {
                                next.text += data.text;
                            }
                            // Token: authoritative thinking_tokens (text empty + estimate>=0) SETS
                            // and locks; deltas accumulate until then.
                            if (data && data.estimatedTokens >= 0) {
                                if (!data.text) {
                                    next.tokens = data.estimatedTokens;
                                    next.tokensAuthoritative = true;
                                } else if (!next.tokensAuthoritative) {
                                    next.tokens = (next.tokens ?? 0) + data.estimatedTokens;
                                }
                            }
                            return next;
                        }),
                    );
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<ThinkingEndedNotification>(
                Msg.toWebView.chat.thinkingEnded,
                (data) => {
                    const parentId = data?.parentToolUseId ?? '';
                    let entryId = this._thinkingMsgs.get(parentId);
                    // A redacted_thinking block has no preceding delta → no entry yet: create a static,
                    // text-less one here so the user still sees that the model thought.
                    if (entryId === undefined) {
                        if (!data?.redacted) {
                            return;
                        }
                        entryId = this._addText<UiThinkingEntry>(
                            { role: 'thinking', text: '', redacted: true },
                            parentId,
                        );
                    }
                    this._mutate(() =>
                        this._transcript.update<UiThinkingEntry>(entryId, (e) => ({
                            ...e,
                            streaming: false,
                            durationMs: e.startedAt ? Date.now() - e.startedAt : 0,
                        })),
                    );
                    this._thinkingMsgs.delete(parentId);
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<CliErrorNotification>(Msg.toWebView.cli.error, (data) => {
                this._addText({ role: 'error', text: data?.message ?? 'Unknown error' });
                // An error can end the turn without a `result`; free the UI so it doesn't stay busy.
                pendingPrompts.turnEnded();
                appState.isBusy = pendingPrompts.busy;
            }),
        );

        this._offs.push(
            bridge.onNotification<ExchangeEndedNotification>(
                Msg.toWebView.chat.exchangeEnded,
                (data) => {
                    if (data?.sessionTokens) {
                        appState.sessionTokens = data.sessionTokens;
                    }
                    // A turn can fail with nothing to show for it: max_turns, budget exhausted or a
                    // refusal produce no failing tool row, so without this the stream just stops and
                    // the user is left guessing. A visible notice is the only place this reaches them.
                    // …but a turn the user stopped is not one of those: the transcript already
                    // carries "[Request interrupted by user]", so a red notice under it would
                    // report their own decision back to them as a failure.
                    if (data?.isError && !isUserAbort(data.errorKind ?? '')) {
                        const label = turnErrorLabel(data.errorKind ?? '');
                        const detail = turnErrorDetail(data.errorText ?? '');
                        this._addText<UiSlashResultEntry>({
                            role: 'slash-result',
                            text: detail ? `${label}: ${detail}` : label,
                            isError: true,
                        });
                    }
                    // Cost/tokens/duration are not a transcript entry: they belong to the exchange,
                    // not to the conversation, so they ride the hover actions row instead of taking
                    // a permanent line under every answer. Keyed by the last entry id of the turn:
                    // exchanges are derived on the fly and have no id of their own, but that entry
                    // is the one the row renders against.
                    if (appState.ui.showCostAndDuration && data?.durationMs != null) {
                        // Same key the row reads: the turn's last text block, not the last entry:
                        // a turn ending on a tool row would otherwise file the figures under an id
                        // nothing renders against.
                        const lastText = [...this._transcript.entries]
                            .reverse()
                            .find(
                                (e) =>
                                    e.kind === 'text' &&
                                    (e.role === 'assistant' || e.role === 'slash-result'),
                            );
                        if (lastText) {
                            this._turnMetrics.set(lastText.id, {
                                costUsd: data.costUsd ?? 0,
                                durationMs: data.durationMs,
                                usage:
                                    data.usage ?? this._turnMetrics.get(lastText.id)?.usage ?? null,
                            });
                        }
                    }
                    if (this._streamingMsgs.size > 0) {
                        const ids = [...this._streamingMsgs.values()];
                        this._mutate(() =>
                            this._transcript.updateMany(ids, (e) =>
                                'streaming' in e ? { ...e, streaming: false } : e,
                            ),
                        );
                        this._streamingMsgs.clear();
                    }
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<ClearedNotification | null>(Msg.toWebView.chat.cleared, (d) => {
                const sameSession = d?.sameSession === true;
                // Abort in-flight requests for the old session so their Promises reject
                // instead of resolving against the new session (or hanging until timeout).
                bridge.rejectAllPending('session changed');
                // clear() fires onCleared, which drops everything keyed on the old entry ids.
                this._mutate(() => this._transcript.clear());
                // The rendered markdown belonged to the entries just dropped; keeping it would let
                // a dead session's messages hold the cache slots the new one needs.
                clearMarkdownCache();
                // The transcript this turn belonged to is gone, so its `result` (the only thing
                // that clears busy) would land on nothing. Without this the spinner outlives the
                // session that started it, with no message under it to explain what it is waiting for.
                appState.isBusy = false;
                // Anything pending was sent to the session that just went.
                this.querySelector('cv-prompt')?.forgetPending();
                appState.currentSessionId = null;
                this._pastListGen++;
                window.clearTimeout(this._pastListRetry);
                appState.pastSubagents = [];
                if (sameSession) {
                    // The same session read back: the drawer keeps what it shows, and its detail
                    // asks for its files again, since the state below that held them is dropped.
                    this._agentsPanel?.republishStack();
                } else {
                    // Another session starts with the drawer closed on its list; how its agents
                    // ended belonged to the one that went. So do its side questions.
                    this._agentsOpen = false;
                    appState.sideQuestion = EMPTY_SIDE;
                    appState.sideQuestionDraft = '';
                    this._drawerTab = 'agents';
                    this._agentOutcomes.clear();
                    // The same session read back keeps these: the process that ran them still lives.
                    this._doneShells = [];
                    this._taskEndStatus = new Map();
                    appState.sessionTokens = null;
                    if (this._agentsPanel) {
                        this._agentsPanel.view = { kind: 'list' };
                        this._agentsPanel.resetTree();
                    }
                }
                appState.oldestLoadedOffset = -1;
                appState.hasMoreHistory = false;
                appState.loadingOlder = false;
                // A reveal still paging belongs to the session that went.
                this._revealToken++;
                appState.contextUsage = null;
                appState.cacheAnchorMs = null;
                appState.cacheCompactedMs = null;
                // The live tasks belonged to the session that just went. Left alone they would
                // hang in the composer with no transcript under them, and their end notifications
                // would land on a session that no longer exists.
                this._liveStepParents = new Set();
                this._endedTasks = new Set();
                this._detailRefresh.cancelAll();
                this._detailRefs = [];
                this._detailRead = new Set();
                this._detailOrphans = new Map();
                this._orphanEvents = new Map();
                this._subagentTasks = new Map();
                this._backgroundTaskIds = new Set();
                this._shellTasks = [];
                appState.shellTaskCount = 0;
                appState.subagentTasks = [];
                // The CLI's advisories are about the session that just went away ("session model
                // could not be restored"), so they'd read as stale against the new one. The dead-CLI
                // row is about the process instead: it survives, and cli_started clears it.
                this._systemNotices?.dismissExcept(CLI_EXITED_KEY);
            }),
        );

        this._offs.push(
            bridge.onNotification<CompactedNotification>(Msg.toWebView.chat.compacted, (data) => {
                // Arrival time: the notification carries no timestamp, and a live one is now.
                appState.cacheCompactedMs = Date.now();
                const atBottom = this._isNearBottom();
                this._appendEntry(CvApp.buildCompactEntry(data));
                if (atBottom) {
                    queueMicrotask(() => this._scrollToBottom());
                }
            }),
        );

        this._offs.push(
            bridge.onNotification<PromptsGoneNotification>(
                Msg.toWebView.chat.promptsGone,
                (data) => {
                    // Dropped by a Stop, or cancelled by the CLI: they will never run, so the
                    // model does not have them and the screen must not show them.
                    const gone = pendingPrompts.remove(data?.uuids ?? []);
                    if (gone.length === 0) {
                        return;
                    }
                    this._mutate(() => this._transcript.removeByUuid(gone.map((g) => g.uuid)));
                    this._pendingShrank();
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<EvictMessagesNotification>(
                Msg.toWebView.chat.evictMessages,
                (data) => {
                    // The CLI retracted these: they reached us, but the model does not have them.
                    // Leaving them up is what makes the transcript diverge from the model's context.
                    const uuids = data?.uuids ?? [];
                    if (uuids.length === 0) {
                        return;
                    }
                    // The maps keyed on entry ids are cleaned by the transcript's onRemoved.
                    this._mutate(() => this._transcript.removeByUuid(uuids));
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<StatusNotification>(Msg.toWebView.chat.status, (data) => {
                // Raw CLI work status; the spinner maps known values to a label (e.g. compacting).
                appState.status = data?.status ?? '';
                // A failed compaction otherwise ends in silence: the spinner just stops and the
                // chat is left un-compacted with no clue why. Surface it as a red centered notice.
                if (data?.compactResult === 'failed') {
                    const why = data.compactError ? `: ${data.compactError}` : '';
                    this._addText<UiSlashResultEntry>({
                        role: 'slash-result',
                        text: `Compaction failed${why}`,
                        isError: true,
                    });
                }
            }),
        );

        this._offs.push(
            bridge.onNotification<ModelChangedNotification>(
                Msg.toWebView.cli.modelChanged,
                (data) => {
                    const m = data?.model ?? '';
                    if (!m) {
                        return;
                    }
                    appState.currentModel = m;
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<ToolPermissionNotification>(
                Msg.toWebView.chat.toolPermission,
                (data) => {
                    if (!data?.id || !data?.name) {
                        return;
                    }
                    if (!data.parentToolUseId) {
                        pendingPrompts.onTurnProgress();
                    }
                    // Gauge update (for assistant messages with only tool_use, no text).
                    if (!data.parentToolUseId && data.usage) {
                        appState.contextUsage = data.usage;
                        appState.cacheAnchorMs = Date.now();
                        appState.cacheCompactedMs = null;
                    }
                    // Dedup by toolUseId (arrives twice: can_use_tool + assistant msg).
                    const existing = this._transcript.findTool(data.id);
                    if (existing) {
                        this._mutate(() =>
                            this._transcript.update<UiToolEntry>(existing.id, (e) => ({
                                ...e,
                                data: {
                                    id: data.id,
                                    name: data.name,
                                    // Merge, don't replace: the two copies need not agree on what the
                                    // CLI injected (ExitPlanMode's plan/planFilePath), and a key one of
                                    // them carries must survive whichever lands second.
                                    input: {
                                        ...((e.data?.input ?? {}) as Record<string, unknown>),
                                        ...((data.input ?? {}) as Record<string, unknown>),
                                    },
                                },
                            })),
                        );
                        return;
                    }
                    const atBottom = this._isNearBottom();
                    this._appendEntry(this.buildToolEntry(data), data.parentToolUseId ?? undefined);
                    if (atBottom) {
                        queueMicrotask(() => this._scrollToBottom());
                    }
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<ToolResultNotification>(Msg.toWebView.chat.toolResult, (data) => {
                if (!data?.toolUseId) {
                    return;
                }
                const tool = this._transcript.findTool(data.toolUseId);
                if (!tool) {
                    return;
                }
                const atBottom = this._isNearBottom();
                this._mutate(() =>
                    this._transcript.update<UiToolEntry>(tool.id, (e) => applyToolResult(e, data)),
                );
                // The result grows the tool row (e.g. an answered ask); follow it down so the
                // view doesn't stay stuck on the tool until the next message arrives.
                if (atBottom) {
                    queueMicrotask(() => this._scrollToBottom());
                }
            }),
        );

        this._offs.push(
            bridge.onNotification<ToolProgressNotification>(
                Msg.toWebView.chat.toolProgress,
                (data) => {
                    if (!data?.toolUseId) {
                        return;
                    }
                    const tool = this._transcript.findTool(data.toolUseId);
                    if (!tool) {
                        return;
                    }
                    // Wire field is elapsedSeconds (from the host); the entry keeps it as
                    // elapsedSec (internal UI state).
                    this._mutate(() =>
                        this._transcript.update<UiToolEntry>(tool.id, (e) => ({
                            ...e,
                            elapsedSec: data.elapsedSeconds ?? 0,
                        })),
                    );
                },
            ),
        );

        // Unprompted history push (session open/resume, CLI respawn, settings re-render).
        // The scroll-up path is a correlated getHistory request handled in _loadOlderHistory.
        this._offs.push(
            bridge.onNotification<HistoryLoadedNotification>(
                Msg.toWebView.chat.historyLoaded,
                (data) => {
                    const events = data?.events ?? [];
                    // Before the replay, not after: a history push replaces the tree, so the ids
                    // these were keyed on are gone, but building the replacement is what refills
                    // them for the replayed turns, and clearing afterwards would drop that. This is
                    // why replaceAll leaves onCleared alone and the drop happens here instead.
                    this._dropAllIds();
                    const out = this._applyHistoryPage(data, events);

                    // Seed the gauge from the last assistant_text event carrying usage. A compaction
                    // met on the way back, before that event, came after it: nothing has cached the
                    // compacted conversation yet.
                    let compactedAfter = false;
                    let seeded = false;
                    appState.cacheCompactedMs = null;
                    for (let i = events.length - 1; i >= 0; i--) {
                        if (events[i].type === Msg.toWebView.chat.compacted) {
                            compactedAfter = true;
                        } else if (events[i].type === Msg.toWebView.chat.assistantText) {
                            const u = (events[i].data as AssistantTextNotification).usage;
                            if (u) {
                                appState.contextUsage = u;
                                appState.cacheAnchorMs =
                                    (events[i].data as AssistantTextNotification).timestamp ?? null;
                                if (compactedAfter) {
                                    appState.cacheCompactedMs =
                                        appState.cacheAnchorMs ?? Date.now();
                                }
                                seeded = true;
                                break;
                            }
                        }
                    }

                    // Said in the transcript on a load only: whoever reopens a session did not watch
                    // the gauge's clock run out, and the figure is behind a hover. Not when the cache
                    // expires under an open pane: the idle time would freeze at the TTL and go stale.
                    // Not mid-turn either: there is no "next message" while one is being answered.
                    const note =
                        seeded && !appState.isBusy
                            ? cacheResumeNote(
                                  cacheState(
                                      appState.contextUsage,
                                      appState.cacheAnchorMs,
                                      Date.now(),
                                      appState.cacheCompactedMs,
                                  ),
                              )
                            : null;
                    if (note) {
                        out.push({ kind: 'text', id: ++_entryIdSeq, role: 'status', text: note });
                    }

                    // A reload of the page keeps the process, so no cli_started reads the window.
                    if (appState.contextWindow <= 0) {
                        void refreshCompactPoint();
                    }

                    appState.loadingOlder = false;
                    this._mutate(() => this._transcript.replaceAll(out));
                    // A page replays Agent rows with their last 3 steps: one an open detail shows
                    // must hold them all again.
                    this._attachDetailLevels();
                    // Land at the bottom, sustained for a few frames: a whole page of transcript
                    // just went in, and images (the one thing rendered async) settle after it.
                    this._scrollToBottom('instant', 6);
                    // A new page is a fresh start for the automatic top-up, which a page of hidden
                    // tool rows can need before there is anything to scroll.
                    this._autoFillPages = 0;
                    this._fillIfUnscrollable();
                },
            ),
        );

        this._offs.push(
            bridge.onNotification<SubagentStartedNotification>(
                Msg.toWebView.chat.subagentStarted,
                (d) => {
                    if (!d?.taskId) {
                        return;
                    }
                    const m = new Map(this._subagentTasks);
                    m.set(d.taskId, {
                        taskId: d.taskId,
                        description: d.description ?? '',
                        toolUseId: d.toolUseId ?? undefined,
                        recentTools: [],
                        usage: { totalTokens: 0, toolUses: 0, durationMs: 0 },
                        startedAt: Date.now(),
                        // Asked here rather than waited for: the list naming this task arrives
                        // BEFORE the task itself (measured 19ms earlier) so a row that only ever
                        // got marked by a later list would sit under the wrong heading until one
                        // happened to come, and for the last task launched, never.
                        background: this._backgroundTaskIds.has(d.taskId),
                    });
                    this._subagentTasks = m;
                    this._publishSubagentTasks(m);
                    this._refreshPastSubagents(
                        appState.currentSessionId ?? undefined,
                        d.toolUseId ?? undefined,
                    );
                    // The Agent row is usually created after this and reads the id in
                    // buildToolEntry; when it got in first, tag it here. Nothing marks the view
                    // stale: the row was just appended, so its render is still pending and will
                    // read the id.
                    const row = d.toolUseId ? this._transcript.findTool(d.toolUseId) : null;
                    if (row && !row.agentId) {
                        this._mutate(() =>
                            this._transcript.update<UiToolEntry>(row.id, (e) => ({
                                ...e,
                                agentId: d.taskId,
                            })),
                        );
                    }
                },
            ),
        );
        this._offs.push(
            bridge.onNotification<SubagentProgressNotification>(
                Msg.toWebView.chat.subagentProgress,
                (d) => {
                    if (!d?.taskId) {
                        return;
                    }
                    const prev = this._subagentTasks.get(d.taskId);
                    if (!prev) {
                        return;
                    }
                    const last = d.lastToolName;
                    const recentTools =
                        last && last !== prev.recentTools[prev.recentTools.length - 1]
                            ? [...prev.recentTools, last].slice(-3)
                            : prev.recentTools;
                    const m = new Map(this._subagentTasks);
                    m.set(d.taskId, {
                        ...prev,
                        activity: d.description || prev.activity,
                        recentTools,
                        toolUseId: d.toolUseId ?? prev.toolUseId,
                        summary: d.summary ?? prev.summary,
                        usage: d.usage ?? prev.usage,
                    });
                    this._subagentTasks = m;
                    this._publishSubagentTasks(m);
                    // One progress event per new step: the only sign of one for a deep agent.
                    this._refreshOpenDetail(
                        d.taskId,
                        d.toolUseId ?? prev.toolUseId,
                        undefined,
                        false,
                    );
                },
            ),
        );
        this._offs.push(
            bridge.onNotification<SubagentEndedNotification>(
                Msg.toWebView.chat.subagentEnded,
                (d) => {
                    const ended = shellEndStatus(d?.status);
                    // Shells only: an agent's end is read from its own row.
                    if (d?.taskId && ended && !this._subagentTasks.has(d.taskId)) {
                        this._taskEndStatus.set(d.taskId, ended);
                    }
                    if (!d?.taskId || !this._subagentTasks.has(d.taskId)) {
                        return;
                    }
                    // The Agent row's own tool_result is launch metadata: it arrives at once and is
                    // never is_error, so the row would settle green however the sub-agent ended. This
                    // notification carries the real outcome; 'stopped' is a cancellation the user
                    // asked for, so only 'failed' turns the row red.
                    const toolUseId = this._subagentTasks.get(d.taskId)?.toolUseId;
                    // Before the task leaves the rows, which is where its parent is read from.
                    this._endedTasks.add(d.taskId);
                    if (toolUseId) {
                        this._endedTasks.add(toolUseId);
                    }
                    this._refreshOpenDetail(
                        d.taskId,
                        toolUseId,
                        this._parentAgentOf(d.taskId),
                        true,
                    );
                    // A new chat has no currentSessionId yet, so nothing else refetches the list.
                    this._refreshPastSubagents(undefined, toolUseId);
                    if (toolUseId && (d.status === 'failed' || d.status === 'stopped')) {
                        this._agentOutcomes.set(toolUseId, d.status);
                    }
                    if (d.status === 'failed' && toolUseId) {
                        const row = this._transcript.findTool(toolUseId);
                        if (row) {
                            this._mutate(() =>
                                this._transcript.update<UiToolEntry>(row.id, (e) => ({
                                    ...e,
                                    status: 'error',
                                })),
                            );
                        }
                    }
                    const m = new Map(this._subagentTasks);
                    m.delete(d.taskId);
                    this._subagentTasks = m;
                    this._publishSubagentTasks(m);
                },
            ),
        );
        this._offs.push(
            bridge.onNotification<SubagentUpdatedNotification>(
                Msg.toWebView.chat.subagentUpdated,
                (d) => {
                    // A patch on a task already here. One we never saw start is not ours to invent:
                    // the CLI backgrounds Bash commands too, and those have no sub-agent row.
                    const prev = d?.taskId ? this._subagentTasks.get(d.taskId) : undefined;
                    if (!prev) {
                        // A shell can end with this patch alone (killed), no subagent_ended after it.
                        const ended = shellEndStatus(d?.status);
                        if (d?.taskId && ended) {
                            this._taskEndStatus.set(d.taskId, ended);
                        }
                        return;
                    }
                    const m = new Map(this._subagentTasks);
                    m.set(d.taskId, {
                        ...prev,
                        // Only what the patch carried: the wire sends the fields that changed, and
                        // a missing one means unchanged, not absent.
                        status: d.status ?? prev.status,
                        activity: d.description || prev.activity,
                    });
                    this._subagentTasks = m;
                    this._publishSubagentTasks(m);
                },
            ),
        );
        this._offs.push(
            bridge.onNotification<BackgroundTasksNotification>(
                Msg.toWebView.chat.backgroundTasks,
                (d) => {
                    // The authoritative set, so it is applied to every tracked task rather than
                    // merged: one that drops off the list is no longer in the background, and one
                    // never seen here never was. An agent's own figures stay untouched.
                    const ids = new Set(d?.taskIds ?? []);
                    // Kept for the tasks that have not arrived yet: this message beats
                    // subagent_started to the WebView, so the set has to outlive the call.
                    this._backgroundTaskIds = ids;
                    const shells = shellTaskRows(d?.tasks, (toolUseId) => {
                        const command = this._transcript.findTool(toolUseId)?.data.input?.command;
                        return typeof command === 'string' ? command : undefined;
                    });
                    this._doneShells = settleShells(
                        this._shellTasks,
                        shells,
                        this._doneShells,
                        this._taskEndStatus,
                        Date.now(),
                    );
                    this._shellTasks = shells;
                    appState.shellTaskCount = this._shellTasks.length;
                    let changed = false;
                    const m = new Map(this._subagentTasks);
                    for (const [id, t] of m) {
                        const background = ids.has(id);
                        if (background !== !!t.background) {
                            m.set(id, { ...t, background });
                            changed = true;
                        }
                    }
                    if (changed) {
                        this._subagentTasks = m;
                        this._publishSubagentTasks(m);
                    }
                },
            ),
        );
        this._offs.push(
            bridge.onNotification(Msg.toWebView.chat.subagentClear, () => {
                if (this._subagentTasks.size > 0) {
                    this._subagentTasks = new Map();
                    appState.subagentTasks = [];
                }
            }),
        );
    }

    override firstUpdated(): void {
        // Scroll listener drives lazy loading of older messages. Attached
        // imperatively to keep a single subscription tied to the host lifecycle.
        this._messagesEl?.addEventListener('scroll', this._onMessagesScroll, { passive: true });
        // A list too short to scroll fires no scroll event: the wheel is what is left to hear the
        // user asking for older history (_onMessagesWheel).
        this._messagesEl?.addEventListener('wheel', this._onMessagesWheel, { passive: true });
    }

    override disconnectedCallback(): void {
        super.disconnectedCallback();
        this._detailRefresh.cancelAll();
        this._messagesEl?.removeEventListener('scroll', this._onMessagesScroll);
        this._messagesEl?.removeEventListener('wheel', this._onMessagesWheel);
        if (this._jumpRaf !== 0) {
            cancelAnimationFrame(this._jumpRaf);
            this._jumpRaf = 0;
        }
        window.removeEventListener('keydown', this._onGlobalEsc);
        this.removeEventListener('agent-open', this._onAgentOpen as EventListener);
        this.removeEventListener('agent-show-in-chat', this._onAgentShowInChat as EventListener);
        this.removeEventListener('compact-expand', this._onCompactExpand as EventListener);
        this.removeEventListener('model-switched', this._onModelSwitched as EventListener);
        this.removeEventListener('pending-remove', this._onPendingRemove as EventListener);
        this.removeEventListener('show-remote-link', this._onShowRemoteLink);
        this.removeEventListener('agents-panel-toggle', this._onAgentsPanelToggle);
        this.removeEventListener('drawer-close', this._onAgentsPanelClose);
        for (const off of this._offs) {
            off();
        }
        this._offs.length = 0;
    }

    /** Esc cancels the nearest open thing, and interrupts generation only when there is none:
     *  a permission/Ask prompt consumes it in the banner, a menu/popover in the native Popover
     *  API, an edit of a queued message here. */
    private _onGlobalEsc = (e: KeyboardEvent): void => {
        if (e.key !== 'Escape' || this._awaitingUser) {
            return;
        }
        // A native popover (model/permission/@ menu) is open → let Esc close it.
        if (document.querySelector(':popover-open')) {
            return;
        }
        // The drawer is the nearest open thing, as a dialog would be: this Esc closes it, and
        // only the next one stops the turn. A modal dialog above it takes this Esc itself.
        if (this._agentsOpen && !hasOpenDialog()) {
            e.preventDefault();
            this._agentsOpen = false;
            return;
        }
        if (!this._isBusy) {
            return;
        }
        e.preventDefault();
        // Same gesture as the Stop button, so it goes through the composer's own stop.
        this.querySelector('cv-prompt')?.stop();
    };

    /** Build UiEntry[] from a replayed page of typed events (chat_history / subagent_loaded).
     *  Uses the SAME build* as the live handlers; only the placement differs (accumulate here,
     *  append/prepend in the caller). Parent-bucket + post-pass = order-independent nesting. */
    private _replayEvents(events: HistoryEventDto[], openToolsArePending = false): UiEntry[] {
        const out: UiEntry[] = [];
        const childrenByParent = new Map<string, UiEntry[]>();
        const place = (entry: UiEntry, parentId?: string | null): void => {
            if (parentId) {
                const bucket = childrenByParent.get(parentId) ?? [];
                bucket.push(entry);
                childrenByParent.set(parentId, bucket);
            } else {
                out.push(entry);
            }
        };
        const findTool = (id: string): UiToolEntry | null => {
            const top = out.find((e): e is UiToolEntry => e.kind === 'tool' && e.toolUseId === id);
            if (top) {
                return top;
            }
            for (const bucket of childrenByParent.values()) {
                const b = bucket.find(
                    (e): e is UiToolEntry => e.kind === 'tool' && e.toolUseId === id,
                );
                if (b) {
                    return b;
                }
            }
            return null;
        };

        for (const ev of events ?? []) {
            switch (ev.type) {
                case Msg.toWebView.chat.userText: {
                    const d = ev.data as UserTextEcho;
                    const e = CvApp.buildUserEntry(d);
                    if (e) {
                        place(e, d.parentToolUseId);
                    }
                    break;
                }
                case Msg.toWebView.chat.assistantText: {
                    const d = ev.data as AssistantTextNotification;
                    if (d.text?.trim()) {
                        const entry = CvApp.buildAssistantEntry(d);
                        place(entry, d.parentToolUseId);
                        this._seedTurnTokens(entry.id, d);
                    }
                    break;
                }
                case Msg.toWebView.chat.toolPermission: {
                    const d = ev.data as ToolPermissionNotification;
                    if (d.id && d.name) {
                        place(this.buildToolEntry(d), d.parentToolUseId);
                    }
                    break;
                }
                case Msg.toWebView.chat.toolResult: {
                    const d = ev.data as ToolResultNotification;
                    const hit = d.toolUseId ? findTool(d.toolUseId) : null;
                    if (hit) {
                        // Replay builds a fresh list nothing is rendering yet, so writing into
                        // the entry here is safe: it reaches the tree already folded.
                        Object.assign(hit, applyToolResult(hit, d));
                    }
                    break;
                }
                case Msg.toWebView.chat.compacted: {
                    place(CvApp.buildCompactEntry(ev.data as CompactedNotification));
                    break;
                }
                default:
                    break;
            }
        }

        closeOpenTools([out, ...childrenByParent.values()], openToolsArePending);

        // Post-pass: attach the kept ≤3 children under each parent Agent tool row.
        if (childrenByParent.size > 0) {
            for (const e of out) {
                if (e.kind !== 'tool') {
                    continue;
                }
                const children = childrenByParent.get(e.toolUseId);
                if (children?.length) {
                    e.children = {
                        items: children.slice(-3),
                        hasMore: children.length > 3,
                        showAll: false,
                    };
                }
            }
        }
        return out;
    }

    /** Scroll-up trigger: within 200px of the top, with older content and no
     *  in-flight fetch, request the next batch. The generous threshold lets
     *  the page land before the very top, avoiding flicker. */
    private _onMessagesScroll = (): void => {
        const el = this._messagesEl;
        if (!el) {
            return;
        }
        // Before the lazy-load guards below: those return early on most scrolls, and the jump
        // button has to follow every one of them. This listener is already passive: a second one
        // for the same event is what we are avoiding.
        this._queueJumpUpdate();
        if (!this._canLoadOlder() || el.scrollTop > 200) {
            return;
        }
        void this._loadOlder();
    };

    /** A wheel turned up over a list too short to scroll, which fires no scroll event: with tool
     *  calls hidden a whole page can come down to a few lines, and older history would be out of
     *  reach. Any upward turn is the user asking for more, so it also lifts the auto-fill cap. */
    private _onMessagesWheel = (e: WheelEvent): void => {
        const el = this._messagesEl;
        if (!el || e.deltaY >= 0) {
            return;
        }
        this._autoFillPages = 0;
        if (el.scrollHeight <= el.clientHeight) {
            void this._loadOlder();
        }
    };

    /** Reload the session's past sub-agents from disk: a running agent's agentId comes from its
     *  meta file, which is how its row can open a detail. Without a sessionId the host answers for
     *  its own current session (a brand-new chat has none here yet). With `expectToolUseId`, one
     *  retry follows if the agent is missing: its meta file may land just after the notice. */
    private _refreshPastSubagents(
        sessionId?: string,
        expectToolUseId?: string,
        retry = true,
    ): void {
        const gen = this._pastListGen;
        fetchSubagentList(sessionId)
            .then((r) => {
                // Stale: the reply is for a session the user has since left.
                const cur = appState.currentSessionId;
                if (gen !== this._pastListGen || (cur !== null && cur !== r.sessionId)) {
                    return;
                }
                appState.pastSubagents = r.agents;
                if (
                    retry &&
                    expectToolUseId &&
                    !r.agents.some((a) => a.toolUseId === expectToolUseId)
                ) {
                    window.clearTimeout(this._pastListRetry);
                    this._pastListRetry = window.setTimeout(
                        () => this._refreshPastSubagents(sessionId, expectToolUseId, false),
                        1000,
                    );
                }
            })
            .catch((e) => {
                logger.warn('[agents] list_subagents failed', e);
                if (
                    gen === this._pastListGen &&
                    sessionId &&
                    sessionId === appState.currentSessionId
                ) {
                    appState.pastSubagents = [];
                }
            });
    }

    /** Older content exists, there is a session to ask about, and no fetch is in flight. */
    private _canLoadOlder(): boolean {
        return (
            appState.hasMoreHistory &&
            !appState.loadingOlder &&
            !!appState.currentSessionId &&
            appState.oldestLoadedOffset >= 0
        );
    }

    /** Fetch the page before the oldest one held, and prepend it anchored. */
    private _loadOlder(): Promise<void> {
        const sessionId = appState.currentSessionId;
        if (!sessionId || !this._canLoadOlder()) {
            return Promise.resolve();
        }
        appState.loadingOlder = true;
        return bridge
            .sendRequest(GetHistoryReq, {
                sessionId,
                beforeOffset: appState.oldestLoadedOffset,
            })
            .then((data) => {
                // Drop the page if the user switched session mid-fetch (the response is stale).
                if (data?.sessionId && data.sessionId !== appState.currentSessionId) {
                    appState.loadingOlder = false;
                    return;
                }
                // The lock stays held across the prepend: _prependWithAnchor releases it once
                // Lit has flushed. Releasing here let the next scroll event fire a second fetch
                // while the first page was still being anchored.
                const out = this._applyHistoryPage(data, data?.events ?? []);
                this._prependWithAnchor(out);
                this._attachDetailLevels();
            })
            .catch(() => {
                if (appState.currentSessionId === sessionId) {
                    appState.loadingOlder = false;
                }
            });
    }

    /**
     * Pull in older pages while the list is too short to scroll. With tool calls hidden a page can
     * come down to a handful of lines, and a scroller with nothing to scroll never fires the event
     * that would ask for more.
     *
     * Measured two frames after Lit's update, not at it: a block the browser has not laid out yet
     * still counts as its contain-intrinsic-size estimate (chat.css), and that would make a short
     * list read as a long one.
     *
     * Capped, or a session that is tool calls end to end would be read back to its first line in
     * one go. Turning the wheel up resets the count (_onMessagesWheel).
     */
    private _fillIfUnscrollable(): void {
        if (this._autoFillPages >= AUTO_FILL_MAX_PAGES || !this._canLoadOlder()) {
            return;
        }
        void this.updateComplete.then(() =>
            requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                    const el = this._messagesEl;
                    // 0 while WebView2 is suspended: nothing measured then is real.
                    if (!el || el.clientHeight === 0 || el.scrollHeight > el.clientHeight) {
                        return;
                    }
                    if (this._autoFillPages >= AUTO_FILL_MAX_PAGES || !this._canLoadOlder()) {
                        return;
                    }
                    this._autoFillPages++;
                    void this._loadOlder();
                }),
            ),
        );
    }

    // Generic over the concrete text-entry type: call sites pass the type argument explicitly
    // (e.g. _addText<UiAssistantEntry>({role:'assistant', …})) so `Omit` works on a single member;
    // Omit over the whole union would collapse to the common keys and drop the role-specific ones.
    /** Returns the id, not the entry: the transcript replaces an entry on every change, so a
     *  reference kept by the caller would name something the tree no longer holds. */
    private _addText<E extends Extract<UiEntry, { kind: 'text' }>>(
        msg: Omit<E, 'kind' | 'id'>,
        parentId = '',
    ): number {
        const entry = { kind: 'text', id: ++_entryIdSeq, ...msg } as E;
        const atBottom = this._isNearBottom();
        this._appendEntry(entry, parentId);
        if (atBottom) {
            queueMicrotask(() => this._scrollToBottom());
        }
        return entry.id;
    }

    /** Append `entry` under the tool row `parentId`, or to the root list when there is no parent
     *  or it isn't in the tree. The ring of three and the upsert live in Transcript.appendChild. */
    private _appendEntry(entry: UiEntry, parentId?: string): void {
        if (parentId) {
            this._liveStepParents.add(parentId);
            if (this._transcript.findTool(parentId)) {
                this._mutate(() => this._transcript.appendChild(parentId, entry, CvApp._childKey));
                this._markUnseen();
                return;
            }
        }
        this._mutate(() => this._transcript.append(entry));
        this._markUnseen();
    }

    private _markUnseen(): void {
        if (this._showJump) {
            this._unseen = true;
        }
    }

    /**
     * Read an agent's whole file and hold it under its Agent row, which must already be in
     * showAll (Transcript.appendChild then keeps every live step too). The file is the base and
     * live steps it did not have yet are kept: the CLI writes as the agent runs, so a read
     * mid-run is everything so far. An agent with no row in the transcript keeps its steps aside,
     * for the drawer's detail alone.
     */
    private _loadAgentTranscript(agentId: string): Promise<void> {
        this._detailLoading = new Map(this._detailLoading).set(
            agentId,
            (this._detailLoading.get(agentId) ?? 0) + 1,
        );
        return fetchSubagent(agentId)
            .then((data) => {
                const p = this._rowForAgent(data.agentId);
                const onStack = this._detailRefs.some(
                    (r) => r.agentId === data.agentId || (!!p && r.toolUseId === p.toolUseId),
                );
                // Off the stack and back to its last 3 while the read was out (detail left):
                // holding the whole file now would undo that.
                switch (replyTarget(!!p, !!p?.children?.showAll, onStack)) {
                    case 'merge': {
                        const running = this._agentStillRunning(data.agentId, p);
                        this._mergeIntoRow(
                            p!,
                            this._replayEvents(data.events ?? [], running),
                            running,
                        );
                        break;
                    }
                    case 'orphan':
                        this._orphanEvents.set(data.agentId, data.events ?? []);
                        this._detailOrphans = new Map(this._detailOrphans).set(
                            data.agentId,
                            this._replayEvents(
                                data.events ?? [],
                                this._agentStillRunning(data.agentId, null),
                            ),
                        );
                        break;
                    case 'drop':
                        return;
                }
                // This file may hold the Agent rows of deeper levels on the stack.
                this._attachDetailLevels();
            })
            .catch((e: unknown) => logger.warn('[agents] get_subagent failed', e))
            .finally(() => {
                const loading = new Map(this._detailLoading);
                const left = (loading.get(agentId) ?? 1) - 1;
                if (left > 0) {
                    loading.set(agentId, left);
                } else {
                    loading.delete(agentId);
                }
                this._detailLoading = loading;
            });
    }

    private _mergeIntoRow(row: UiToolEntry, steps: readonly UiEntry[], running: boolean): void {
        this._mutate(() =>
            this._transcript.update<UiToolEntry>(row.id, (e) => ({
                ...e,
                children: {
                    items: mergeAgentSteps(steps, e.children?.items ?? [], CvApp._childKey, {
                        running,
                    }),
                    hasMore: false,
                    showAll: true,
                },
            })),
        );
    }

    /**
     * The Agent row of `agentId`. A row replayed from its parent's file carries its agentId only
     * from its tool_result, which a running agent has not written yet: such a row is found
     * through the detail stack (by toolUseId) and gets the agentId stamped on, so later reads and
     * lookups find it directly.
     */
    private _rowForAgent(agentId: string): UiToolEntry | null {
        const direct = this._transcript.findToolByAgentId(agentId);
        if (direct) {
            return direct;
        }
        const ref = this._detailRefs.find((r) => r.agentId === agentId);
        const viaStack = ref ? this._agentRowOf(ref) : null;
        if (!viaStack || (viaStack.agentId && viaStack.agentId !== agentId)) {
            return null;
        }
        this._mutate(() =>
            this._transcript.update<UiToolEntry>(viaStack.id, (e) => ({ ...e, agentId })),
        );
        return this._transcript.findTool(viaStack.toolUseId);
    }

    /** Give every level of the detail stack its steps, once rows have arrived: opened from the
     *  list, a deep agent's row comes with its parent's file, in whatever order the reads
     *  answer. */
    private _attachDetailLevels(): void {
        for (const ref of this._detailRefs) {
            const row = ref.agentId ? this._rowForAgent(ref.agentId) : this._agentRowOf(ref);
            const agentId = ref.agentId ?? row?.agentId;
            const orphan = agentId ? this._detailOrphans.get(agentId) : undefined;
            switch (levelAttach(!!row, !!row?.children?.showAll, !!orphan)) {
                case 'graft': {
                    const running = this._agentStillRunning(agentId!, row);
                    this._mergeIntoRow(
                        row!,
                        this._replayEvents(this._orphanEvents.get(agentId!) ?? [], running),
                        running,
                    );
                    this._dropOrphan(agentId!);
                    break;
                }
                case 'open':
                    this._holdAll(row!);
                    // A read still out answers on this row now that it exists. A row that already
                    // holds all its steps needs no read.
                    if (
                        agentId &&
                        !this._detailLoading.has(agentId) &&
                        (!row!.children?.items.length || row!.children.hasMore)
                    ) {
                        this._detailRead.add(agentId);
                        void this._loadAgentTranscript(agentId);
                    }
                    break;
                default:
                    break;
            }
        }
    }

    /** A compact separator's <details> opened for the first time: fetch the summary lazily
     *  and cache it (`loaded` gates a refetch on collapse/re-expand). */
    private _onCompactExpand = (e: CustomEvent<{ uuid: string }>): void => {
        const { uuid } = e.detail ?? {};
        if (!uuid) {
            return;
        }
        const entry = this._transcript.entries.find(
            (en): en is UiCompactEntry =>
                en.kind === 'text' && en.role === 'compact' && en.uuid === uuid,
        );
        if (!entry || entry.loaded) {
            return;
        }
        fetchCompactSummary(appState.currentSessionId, uuid)
            .then((res) => {
                this._mutate(() =>
                    this._transcript.update<UiCompactEntry>(entry.id, (en) => ({
                        ...en,
                        summary: res.summary,
                        loaded: true,
                    })),
                );
            })
            .catch(() => {
                /* timeout / not found: leave "Loading…" as-is */
            });
    };

    /** User picked a model from the menu (cv-prompt): show "Switched to X", but only
     *  during a live chat, not on an empty transcript (nothing above it would be noise). */
    private _onModelSwitched = (e: CustomEvent<{ value: string }>): void => {
        const value = e.detail?.value;
        if (!value || this._transcript.entries.length === 0) {
            return;
        }
        this._addText({ role: 'status', text: `Switched to ${modelLabel(value)}` });
    };

    /**
     * The CLI read a prompt that was sent mid-turn. Its bubble has been drawn at the bottom
     * (pendingLast) without being there in the transcript: now it is put there for real, where
     * the reply that follows will find it.
     *
     * A merge is one message for the model and one line in the .jsonl, so it becomes one bubble
     * here too, built from the replay: reopening the session then shows what was on screen.
     *
     * Follows only if the view was already at the bottom, read before the mutation: moving the
     * bubble is what changes the height.
     */
    private _onPendingRead(
        action: Exclude<ReplayAction, { kind: 'ignore' }>,
        replay: UiUserEntry | UiSlashResultEntry | null,
        timestamp: number,
    ): void {
        const atBottom = this._isNearBottom();
        this._mutate(() => {
            if (action.kind === 'read') {
                this._transcript.moveToEnd(action.uuid);
            } else {
                this._transcript.removeByUuid([...action.absorbed, action.uuid]);
            }
        });
        if (action.kind === 'merged' && replay) {
            if (replay.role === 'user') {
                replay.timestamp = timestamp;
            }
            this._appendEntry(replay);
        }
        appState.queuedUuids = pendingPrompts.uuids;
        // A prompt read after the turn ended starts a turn of its own: nothing else says so.
        pendingPrompts.turnStarted();
        appState.isBusy = true;
        if (atBottom) {
            queueMicrotask(() => this._scrollToBottom());
        }
    }

    /** A prompt stopped being pending without being read. The last one to go with no turn
     *  running is what frees the composer: nothing else will. */
    private _pendingShrank(): void {
        appState.queuedUuids = pendingPrompts.uuids;
        appState.isBusy = pendingPrompts.busy;
    }

    private _onPendingRemove = (e: CustomEvent<{ uuid: string }>): void => {
        void this._takeBack(e.detail?.uuid ?? '');
    };

    /**
     * Take a prompt back from the CLI's queue. Only the CLI knows whether it is still there: the
     * bubble goes, and its text returns to the composer, only on its word. Too late, and the
     * prompt is part of the conversation: its replay has moved the bubble, or is about to.
     */
    private async _takeBack(uuid: string): Promise<void> {
        if (!pendingPrompts.beginTakeBack(uuid)) {
            return;
        }
        let cancelled: boolean;
        try {
            cancelled = (await bridge.sendRequest(CancelPromptReq, { uuid })).cancelled;
        } catch {
            // No answer: a timeout, or the session swapped underneath. Nothing is known, so
            // nothing is said and nothing is removed.
            pendingPrompts.endTakeBack(uuid, false);
            return;
        }
        const prompt = pendingPrompts.endTakeBack(uuid, cancelled);
        if (!cancelled) {
            this._systemNotices?.push({
                key: 'pending-too-late',
                severity: 'info',
                message: 'That message had already been read.',
            });
            return;
        }
        if (!prompt) {
            return;
        }
        this._mutate(() => this._transcript.removeByUuid([uuid]));
        this._pendingShrank();
        this.querySelector('cv-prompt')?.restoreToComposer(prompt);
    }

    /** Stable identity of a sub-agent child: toolUseId for tools, uuid for text. */
    private static _childKey(e: UiEntry): string {
        if (e.kind === 'tool') {
            return e.toolUseId;
        }
        return ('uuid' in e ? e.uuid : undefined) ?? `t${e.id}`;
    }

    // Pure DTO → UiEntry builders, shared by the live handlers (then append)
    // and the history replay (then batch/prepend). Zero side effects: no _entries,
    // no _appendEntry, no scroll, no gauge. The one construction path for both.

    /** A user message → a user or slash-result entry (with lazy image/file chips), or null when
     *  it's a sub-agent tool-result echo / meta-injection / empty envelope that shouldn't render. */
    private static buildUserEntry(d: UserTextEcho): UiUserEntry | UiSlashResultEntry | null {
        if (d.parentToolUseId && !d.text?.startsWith('[Request interrupted')) {
            return null;
        }
        const text = d.text ?? '';
        // A slash command's local output (<local-command-stdout>/stderr>) is its own role: a centered
        // pill, not a user bubble. Empty output (e.g. the /model picker) renders nothing.
        const lco = parseLocalCommandOutput(text);
        if (lco) {
            return lco.text
                ? {
                      kind: 'text',
                      id: ++_entryIdSeq,
                      role: 'slash-result',
                      text: lco.text,
                      isError: lco.isError,
                      timestamp: d.timestamp ?? undefined,
                  }
                : null;
        }
        // Once, here: not at render time. Live the composer hands the refs over structured;
        // replayed they are still a tag inside the text, as in any session the terminal or VS
        // Code wrote.
        const { text: ownText, refs: parsedRefs } = parseIdeContextTags(text);
        const ideRefs = d.ideRefs ?? parsedRefs;
        const images: UiImage[] = (d.images ?? []).map((img) => ({
            name: 'image',
            lazy: img.uuid ? { uuid: img.uuid, blockIdx: img.blockIdx } : undefined,
            preview: img.preview ?? undefined,
        }));
        const files: UiFile[] = (d.files ?? []).map((f) => ({
            name: f.name ?? 'file',
            lazy: f.uuid ? { uuid: f.uuid, blockIdx: f.blockIdx } : undefined,
        }));
        // CLI meta-injections are filtered host-side (ContentBlockTranslator via MetaInjection),
        // so anything that reaches here is a real user turn.
        if (!ownText && images.length === 0 && files.length === 0 && ideRefs.length === 0) {
            return null;
        }
        return {
            kind: 'text',
            id: ++_entryIdSeq,
            role: 'user',
            text: ownText,
            uuid: d.uuid ?? undefined,
            images: images.length > 0 ? images : undefined,
            files: files.length > 0 ? files : undefined,
            ideRefs: ideRefs.length > 0 ? ideRefs : undefined,
            timestamp: d.timestamp ?? undefined,
        };
    }

    /** AssistantTextNotification → an assistant text entry. */
    private static buildAssistantEntry(d: AssistantTextNotification): UiAssistantEntry {
        return {
            kind: 'text',
            id: ++_entryIdSeq,
            role: 'assistant',
            text: d.text ?? '',
            timestamp: d.timestamp ?? undefined,
            uuid: d.uuid ?? undefined,
            error: d.error ?? undefined,
        };
    }

    /** CompactedNotification → the compact separator. Header-only: the summary text is fetched
     *  lazily on first expand (compact-expand listener) and cached via `loaded`. */
    private static buildCompactEntry(d: CompactedNotification | null): UiCompactEntry {
        return {
            kind: 'text',
            id: ++_entryIdSeq,
            role: 'compact',
            text: '',
            uuid: d?.uuid ?? '',
            trigger: d?.trigger ?? 'auto',
            preTokens: d?.preTokens ?? 0,
            loaded: false,
        };
    }

    /** ToolPermissionNotification → a pending tool row. An Agent row takes the id of the
     *  sub-agent it launched: task_started names both ids and lands just before this, whereas
     *  the result only carries agentId in history: live it is null, and without it the row has
     *  no transcript to open. */
    private buildToolEntry(d: ToolPermissionNotification): UiToolEntry {
        const input = (d.input ?? {}) as Record<string, unknown>;
        const spawned = [...this._subagentTasks.values()].find((t) => t.toolUseId === d.id);
        return {
            kind: 'tool',
            id: ++_entryIdSeq,
            toolUseId: d.id,
            data: { id: d.id, name: d.name, input },
            status: 'pending',
            result: '',
            fullLineCount: 0,
            elapsedSec: 0,
            agentId: spawned?.taskId,
        };
    }

    /** Publish the running sub-agents, each linked to the task that launched it. The wire has no
     *  parent link (task_started only names the Agent row) so it is read off the tree, where
     *  nesting is the row's position. Recomputed on every update: a task can beat its own row by a
     *  few ms and would otherwise stay flat. */
    private _publishSubagentTasks(tasks: Map<string, SubagentTask>): void {
        // The Agent row enclosing the one that launched this task. Descends carrying the current
        // container, so finding the row IS finding its parent.
        const enclosingToolOf = (toolUseId?: string): string | undefined => {
            if (!toolUseId) {
                return undefined;
            }
            const walk = (
                list: readonly UiEntry[],
                container?: string,
            ): string | undefined | false => {
                for (const e of list) {
                    if (e.kind !== 'tool') {
                        continue;
                    }
                    if (e.toolUseId === toolUseId) {
                        return container;
                    }
                    if (e.children?.items.length) {
                        const hit = walk(e.children.items, e.toolUseId);
                        if (hit !== false) {
                            return hit;
                        }
                    }
                }
                return false; // not in this branch: distinct from "found, no container"
            };
            const hit = walk(this._transcript.entries);
            return hit === false ? undefined : hit;
        };

        const byToolUse = new Map<string, string>();
        for (const t of tasks.values()) {
            if (t.toolUseId) {
                byToolUse.set(t.toolUseId, t.taskId);
            }
        }
        const linked = [...tasks.values()].map((t) => {
            const parentTool = enclosingToolOf(t.toolUseId);
            return { ...t, parentTaskId: parentTool ? byToolUse.get(parentTool) : undefined };
        });
        // Unordered: buildAgentRows nests and sorts them for the drawer.
        appState.subagentTasks = linked;
    }

    private get _agentRows(): AgentRow[] {
        const live = appState.subagentTasks;
        const past = appState.pastSubagents;
        if (this._agentRowsCache?.live !== live || this._agentRowsCache.past !== past) {
            this._agentRowsCache = { live, past, rows: buildAgentRows(live, past) };
        }
        return this._agentRowsCache.rows;
    }

    private _onAgentsPanelToggle = (): void => {
        this._agentsOpen = !this._agentsOpen;
        if (this._agentsOpen) {
            this._refreshPastSubagents(appState.currentSessionId ?? undefined);
            // The pill carries the unread mark: opening from it goes where the news is.
            if (appState.sideQuestion.unread) {
                this._drawerTab = 'btw';
            }
            this._markSideSeen();
        }
    };

    private _setSide(patch: Partial<SideQuestionState>): void {
        appState.sideQuestion = { ...appState.sideQuestion, ...patch };
    }

    /** The Agents tab exists when the pill would show for agents alone. */
    private _hasAgentsTab(): boolean {
        return (
            pillState(agentCounts(this._agentRows), appState.shellTaskCount, 0).kind !== 'hidden'
        );
    }

    private _tabState() {
        return drawerTabState(this._hasAgentsTab(), appState.sideQuestion.shown, this._drawerTab);
    }

    private _activeDrawerTab(): 'agents' | 'btw' {
        return this._tabState().active;
    }

    private _markSideSeen(): void {
        if (this._agentsOpen && this._activeDrawerTab() === 'btw' && appState.sideQuestion.unread) {
            this._setSide({ unread: false });
        }
    }

    /** /btw, the menu entry or the reply-text menu: the drawer opens on the Side question tab.
     *  A question is asked at once; a quote only goes into the draft. */
    openSideQuestion(question?: string, quote?: string): void {
        if (quote) {
            appState.sideQuestionDraft = appendQuote(appState.sideQuestionDraft, quote);
        }
        this._setSide({ shown: true, unread: false });
        this._drawerTab = 'btw';
        if (!this._agentsOpen) {
            this._agentsOpen = true;
            this._refreshPastSubagents(appState.currentSessionId ?? undefined);
        }
        if (question) {
            void this._askSide(question);
        }
        // The tab may be created in this very update, by the drawer's own render after ours.
        void this.updateComplete
            .then(() => this._sideDrawer?.updateComplete)
            .then(() => this._sidePanel?.focusInput());
    }

    private async _askSide(question: string): Promise<void> {
        const side = appState.sideQuestion;
        // A new question supersedes the one still waiting, as in VS Code: the CLI stops it.
        if (side.pending) {
            this._cancelSide(side.pending.id);
        }
        const thread: SideItem[] = side.pending
            ? [...side.thread, stoppedItem(side.pending, Date.now())]
            : [...side.thread];
        const id = crypto.randomUUID();
        const askedAt = Date.now();
        this._setSide({ thread, pending: { id, question, askedAt }, shown: true });
        let item: SideItem;
        try {
            // Past the host's own five minutes, so a slow answer ends in its timeout error and not
            // in the bridge's default 30 s, which would drop an answer still on its way.
            const r = await bridge.sendRequest(
                SideQuestionReq,
                { id, question, history: historyOf(thread) },
                SIDE_QUESTION_TIMEOUT_MS,
            );
            item = r.error
                ? { id, question, kind: 'error', error: r.error, askedAt, at: Date.now() }
                : {
                      id,
                      question,
                      kind: 'answer',
                      response:
                          r.response ??
                          '(No answer for this side question. Try again, or ask in the main conversation.)',
                      fallbackNotice: r.fallbackNotice ?? undefined,
                      askedAt,
                      at: Date.now(),
                  };
        } catch (err) {
            item = {
                ...rejectionItem(id, question, err instanceof Error ? err.message : '', Date.now()),
                askedAt,
            };
        }
        if (!acceptsAnswer(appState.sideQuestion, id)) {
            return;
        }
        const seen = this._agentsOpen && this._activeDrawerTab() === 'btw';
        this._setSide({
            thread: [...appState.sideQuestion.thread, item],
            pending: null,
            unread: !seen,
        });
    }

    private _onOpenSideQuestion = (e: Event): void => {
        this.openSideQuestion((e as CustomEvent<{ question?: string }>).detail?.question);
    };

    private _onSideSend = (e: CustomEvent<{ question: string }>): void => {
        appState.sideQuestionDraft = '';
        void this._askSide(e.detail.question);
    };

    private _cancelSide(id: string): void {
        bridge.sendNotification(Msg.fromWebView.cli.cancelSideQuestion, { id });
    }

    /** Stop: the question stays in the thread, marked cancelled, and the CLI drops it. */
    private _onSideStop = (): void => {
        const { pending, thread } = appState.sideQuestion;
        if (!pending) {
            return;
        }
        this._cancelSide(pending.id);
        this._setSide({ thread: [...thread, stoppedItem(pending, Date.now())], pending: null });
    };

    private _onSideClear = (): void => {
        const pending = appState.sideQuestion.pending;
        if (pending) {
            this._cancelSide(pending.id);
        }
        this._setSide({ thread: [], pending: null, unread: false, shown: false });
        this._drawerTab = 'agents';
        if (!this._hasAgentsTab()) {
            this._agentsOpen = false;
        }
    };

    private _onDrawerTabChange = (e: CustomEvent<{ id: string }>): void => {
        this._drawerTab = e.detail.id === 'btw' ? 'btw' : 'agents';
        this._markSideSeen();
    };

    /** An Agent row in the chat: the drawer opens, or stays open, on that agent's detail. The
     *  drawer keys its rows by toolUseId, which a running agent replayed from its file may be
     *  all it has; agentId finds a past one listed without it. */
    private _onAgentOpen = (e: CustomEvent<AgentOpenDetail>): void => {
        const { agentId, toolUseId, description } = e.detail ?? {};
        const panel = this._agentsPanel;
        if (!panel || (!agentId && !toolUseId)) {
            return;
        }
        const row = this._agentRows.find(
            (r) =>
                (!!toolUseId && r.toolUseId === toolUseId) ||
                (!!agentId && (r.agentId === agentId || r.taskId === agentId)),
        );
        this._drawerTab = 'agents';
        if (!this._agentsOpen) {
            this._agentsOpen = true;
            this._refreshPastSubagents(appState.currentSessionId ?? undefined);
        }
        const tool = toolUseId ? this._transcript.findTool(toolUseId) : null;
        panel.openAgent(row?.key ?? toolUseId ?? agentId!, {
            description: String(tool?.data?.input?.description ?? description ?? ''),
            agentId: agentId || undefined,
            toolUseId,
        });
    };

    /** The drawer's "Show in chat". A second click while one is still loading pages replaces it:
     *  the user's latest intent wins, and the older loop stops at its next check. */
    private _onAgentShowInChat = (e: CustomEvent<{ toolUseId?: string }>): void => {
        const toolUseId = e.detail?.toolUseId;
        if (toolUseId) {
            void this._revealAgentRow(toolUseId);
        }
    };

    private _revealToken = 0;
    private _flashTimer = 0;
    private _flashEl: HTMLElement | null = null;

    /** Wait for a page fetch already in flight (ours or a scroll's) to finish landing. */
    private async _settleOlder(): Promise<void> {
        for (let i = 0; i < REVEAL_SETTLE_TRIES && appState.loadingOlder; i++) {
            await new Promise<void>((r) => window.setTimeout(r, 50));
        }
        await this.updateComplete;
    }

    /** Reveal's paging: older pages fetched back to back until one holds `toolUseId`, then
     *  prepended in a single render. Not anchored: the reveal jumps to the row, and each anchored
     *  prepend re-renders the whole unkeyed transcript, which is where a page's time went. The
     *  lock is held for the batch so a scroll cannot slip a page in between. A page answering
     *  after the reveal went stale is not applied, so the offset never runs ahead of the list. */
    private async _loadOlderUntil(toolUseId: string, stale: () => boolean): Promise<void> {
        const sessionId = appState.currentSessionId;
        if (!sessionId || !this._canLoadOlder()) {
            return;
        }
        appState.loadingOlder = true;
        try {
            const { items } = await pageBackUntil(
                appState.oldestLoadedOffset,
                REVEAL_MAX_PAGES,
                async (beforeOffset) => {
                    if (stale()) {
                        return null;
                    }
                    const data = await bridge
                        .sendRequest(GetHistoryReq, { sessionId, beforeOffset })
                        .catch(() => undefined);
                    if (!data || stale() || (data.sessionId && data.sessionId !== sessionId)) {
                        return null;
                    }
                    const page = this._applyHistoryPage(data, data.events ?? []);
                    return {
                        items: page,
                        offset: appState.oldestLoadedOffset,
                        hasMore: appState.hasMoreHistory,
                    };
                },
                (page) => topLevelToolId(page, toolUseId) !== null,
            );
            if (items.length && appState.currentSessionId === sessionId) {
                this._mutate(() => this._transcript.prepend(items));
                this._attachDetailLevels();
            }
        } finally {
            if (appState.currentSessionId === sessionId) {
                appState.loadingOlder = false;
            }
        }
    }

    /** Scroll the chat to the top-level Agent row holding `toolUseId` (a nested agent shows its
     *  ancestor's row, the only one the chat draws) and flash it. Older pages are loaded until
     *  it turns up, the history runs out, a page brings nothing new, or the page cap is hit.
     *  False when the row is not in the conversation (a compact may have taken it). */
    private async _revealAgentRow(toolUseId: string): Promise<boolean> {
        const token = ++this._revealToken;
        const session = appState.currentSessionId;
        // A newer click, or a session swap, makes everything this loop does moot.
        const stale = (): boolean =>
            token !== this._revealToken || appState.currentSessionId !== session;
        const find = (): string | null => topLevelToolId(this._transcript.entries, toolUseId);
        let rowId = find();
        // The first page may not have landed yet: its offset is what _canLoadOlder reads.
        for (
            let i = 0;
            !rowId && i < REVEAL_SETTLE_TRIES / 2 && appState.oldestLoadedOffset < 0;
            i++
        ) {
            await new Promise<void>((r) => window.setTimeout(r, 50));
            if (stale()) {
                return false;
            }
            rowId = find();
        }
        if (!rowId) {
            await this._settleOlder();
            if (stale()) {
                return false;
            }
            rowId = find();
        }
        if (!rowId) {
            // Loading takes a while: the drawer goes, so the chat shows the pages arriving.
            this._agentsOpen = false;
            await this._loadOlderUntil(toolUseId, stale);
            await this.updateComplete;
            if (stale()) {
                return false;
            }
            rowId = find();
        }
        const lookup = (): HTMLElement | null =>
            rowId
                ? (this._messagesEl?.querySelector<HTMLElement>(
                      `cv-tool-row[data-tool-use-id="${CSS.escape(rowId)}"]`,
                  ) ?? null)
                : null;
        const el = lookup();
        // Over the chat, the drawer would hide both the row and the notice.
        if (this._agentsOpen && this._sideDrawer?.overlay) {
            this._agentsOpen = false;
            await this.updateComplete;
            if (stale()) {
                return false;
            }
        }
        if (!el || !rowId) {
            this._systemNotices?.push({
                key: 'agent-row-gone',
                severity: 'info',
                message: "This agent's row is no longer in the conversation",
            });
            return false;
        }
        // A page still settling re-applies its distance from the bottom on every resize, which
        // would pull the row back out of view.
        for (const ro of this._prependObservers) {
            ro.disconnect();
        }
        el.scrollIntoView({ block: 'center' });
        // The list scrolls smoothly, and content-visibility estimates can move the row once more:
        // blink only once it has stopped where the user will look, or the blink ends off screen.
        let drifted = false;
        for (let still = 0, last = NaN, frame = 0; still < 3 && frame < 90; frame++) {
            await new Promise<void>((r) => requestAnimationFrame(() => r()));
            if (stale() || el.dataset.toolUseId !== rowId) {
                return false;
            }
            const top = el.getBoundingClientRect().top;
            still = Math.abs(top - last) < 1 ? still + 1 : 0;
            last = top;
            const box = this._messagesEl?.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            if (
                still === 3 &&
                !drifted &&
                box &&
                Math.abs(r.top + r.height / 2 - (box.top + box.height / 2)) > 24
            ) {
                drifted = true;
                still = 0;
                el.scrollIntoView({ block: 'center' });
            }
        }
        this._flash(el, rowId);
        this._pinRow(el, rowId, stale);
        return true;
    }

    /** Keep a revealed row centred for a few seconds: rows a long page brought in keep settling
     *  their height (content-visibility estimates) after the scroll stopped, and push it out of
     *  view. Any wheel, key or pointer on the list hands the scroll back to the user. */
    private _pinRow(el: HTMLElement, toolUseId: string, stale: () => boolean): void {
        const box = this._messagesEl;
        if (!box) {
            return;
        }
        let done = false;
        const stop = (): void => {
            done = true;
        };
        const opts = { once: true, passive: true } as const;
        box.addEventListener('wheel', stop, opts);
        box.addEventListener('pointerdown', stop, opts);
        box.addEventListener('keydown', stop, opts);
        const end = performance.now() + PIN_MS;
        const tick = (): void => {
            if (done || stale() || el.dataset.toolUseId !== toolUseId || performance.now() > end) {
                box.removeEventListener('wheel', stop);
                box.removeEventListener('pointerdown', stop);
                box.removeEventListener('keydown', stop);
                return;
            }
            const b = box.getBoundingClientRect();
            const r = el.getBoundingClientRect();
            if (Math.abs(r.top + r.height / 2 - (b.top + b.height / 2)) > 24) {
                el.scrollIntoView({ block: 'center', behavior: 'instant' });
            }
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }

    /** Restart the class, so a second flash on the same row is seen too. */
    private _flash(el: HTMLElement, toolUseId: string): void {
        window.clearTimeout(this._flashTimer);
        this._flashEl?.classList.remove('cv-flash');
        el.classList.remove('cv-flash');
        void el.offsetWidth;
        el.classList.add('cv-flash');
        this._flashEl = el;
        this._flashTimer = window.setTimeout(() => {
            el.classList.remove('cv-flash');
            this._flashEl = null;
        }, FLASH_MS);
        // Lit reuses unkeyed nodes: if this one now shows another row, the flash is not its.
        const watch = (): void => {
            if (this._flashEl !== el) {
                return;
            }
            if (el.dataset.toolUseId !== toolUseId) {
                el.classList.remove('cv-flash');
                this._flashEl = null;
                return;
            }
            requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
    }

    /** Opening the drawer runs the dialog's focusing steps, which move focus onto its first
     *  focusable element: hand it back, so the caret stays where the user types. On the Side
     *  question tab that is its own box. */
    private _onAgentsDrawerToggle = (e: Event): void => {
        const detail = (e as CustomEvent<{ newState?: string } | undefined>).detail;
        if (detail?.newState === 'open') {
            if (this._activeDrawerTab() === 'btw') {
                this._sidePanel?.focusInput();
            } else {
                this.querySelector('cv-prompt')?.focusInput();
            }
        }
    };

    /** A failed agent from history has only its Agent row to say so: red, as the chat shows it.
     *  An error with no result is the replay's mark for an interrupted call, not a failure.
     *  Asked for the rows the drawer shows, not the whole list. */
    private _agentOutcomeOf = (toolUseId: string): AgentOutcome | undefined => {
        const known = this._agentOutcomes.get(toolUseId);
        if (known) {
            return known;
        }
        const row = this._transcript.findTool(toolUseId);
        return row?.status === 'error' && row.result ? 'failed' : undefined;
    };

    /** Read on each render of the drawer, not cached with the rows: the transcript changes
     *  under them (a page of history, a result landing). */
    private _agentTotalsOf = (toolUseId: string): AgentRunTotalsDto | null =>
        this._transcript.findTool(toolUseId)?.extras?.agentTotals ?? null;

    private _drawerTabs(): DrawerTab[] {
        const side = appState.sideQuestion;
        const tabs: DrawerTab[] = [];
        // Always rendered, its tab only hidden: the view keeps its detail and tree while the
        // session has no agent listed (a list still loading, an Options reload emptying it).
        tabs.push({
            id: 'agents',
            label: 'Agents',
            hidden: !this._tabState().agentsVisible,
            content: html`<cv-agents-view
                .rows=${this._agentRows}
                .shellTasks=${this._shellTasks}
                .doneShells=${this._doneShells}
                .detail=${this._agentDetail}
                .pendingToolUseId=${this._pendingToolUseId}
                .sessionTitle=${this._sessionTitle}
                .outcomeOf=${this._agentOutcomeOf}
                .totalsOf=${this._agentTotalsOf}
                ?open=${this._agentsOpen}
                ?shown=${this._agentsOpen && this._activeDrawerTab() === 'agents'}
                @agents-detail-change=${this._onAgentsDetailChange}
            ></cv-agents-view>`,
        });
        if (side.shown) {
            tabs.push({
                id: 'btw',
                label: 'Aside',
                dot: side.unread,
                content: html`<cv-side-question
                    .state=${side}
                    .ctrlEnterToSend=${appState.ui.useCtrlEnterToSend}
                ></cv-side-question>`,
                actions: html`<button
                    class="cv-icon-btn"
                    type="button"
                    data-tip="Clear side questions"
                    aria-label="Clear side questions"
                    ?disabled=${side.thread.length === 0 && !side.pending}
                    @click=${this._onSideClear}
                >
                    <span class="cv-icon cv-icon-delete"></span>
                </button>`,
            });
        }
        return tabs;
    }

    private _onAgentsPanelClose = (): void => {
        this._agentsOpen = false;
    };

    /** Its file is not finished yet: a tool there without a result is still running, not
     *  interrupted. */
    private _agentStillRunning(agentId: string, row: UiToolEntry | null): boolean {
        if (this._endedTasks.has(agentId) || (!!row && this._endedTasks.has(row.toolUseId))) {
            return false;
        }
        // A live task is named by its taskId, which is the agentId it spawned.
        const live = this._agentRows.some(
            (r) =>
                r.running &&
                (r.agentId === agentId ||
                    r.taskId === agentId ||
                    (!!row && r.toolUseId === row.toolUseId)),
        );
        // Never seen as a task (it started before this pane was listening): its row is all
        // there is to go by.
        return live || row?.status === 'pending';
    }

    /** Read the open detail of an agent that streams no steps again, after an event about its
     *  task; on its end, its parent's too, where its Agent row settles. */
    private _refreshOpenDetail(
        taskId: string,
        toolUseId: string | undefined,
        parent: { agentId?: string; toolUseId?: string } | undefined,
        taskEnded: boolean,
    ): void {
        if (this._detailRefs.length === 0) {
            return;
        }
        const targets = detailRefreshTargets(
            this._detailRefs,
            { agentId: taskId, toolUseId },
            parent,
            (t) => this._liveStepParents.has(t),
            taskEnded,
        );
        for (const agentId of targets) {
            this._detailRefresh.request(agentId);
        }
    }

    private _parentAgentOf(taskId: string): { agentId?: string; toolUseId?: string } | undefined {
        const all = this._agentRows;
        const me = all.find((r) => r.taskId === taskId);
        const p = me?.parentKey ? all.find((r) => r.key === me.parentKey) : undefined;
        return p ? { agentId: p.agentId ?? p.taskId, toolUseId: p.toolUseId } : undefined;
    }

    private _agentRowOf(ref: AgentRef): UiToolEntry | null {
        return (
            (ref.toolUseId ? this._transcript.findTool(ref.toolUseId) : null) ??
            (ref.agentId ? this._transcript.findToolByAgentId(ref.agentId) : null)
        );
    }

    /** Mark an Agent row as holding all its steps, so live ones are not trimmed to the last 3. */
    private _holdAll(row: UiToolEntry): void {
        this._mutate(() =>
            this._transcript.update<UiToolEntry>(row.id, (e) => ({
                ...e,
                children: {
                    items: e.children?.items ?? [],
                    hasMore: e.children?.hasMore ?? false,
                    showAll: true,
                },
            })),
        );
    }

    private _dropOrphan(agentId: string): void {
        this._orphanEvents.delete(agentId);
        if (this._detailOrphans.has(agentId)) {
            const orphans = new Map(this._detailOrphans);
            orphans.delete(agentId);
            this._detailOrphans = orphans;
        }
    }

    /** The drawer's detail stack changed: the agents it now shows keep all their steps and get
     *  their file read; the ones it left go back to their last 3, so an agent nobody is looking
     *  at holds little. */
    private _onAgentsDetailChange = (e: Event): void => {
        const next = (e as CustomEvent<{ refs: AgentRef[] }>).detail?.refs ?? [];
        const { entered, left, resolved } = detailStackDiff(this._detailRefs, next);
        this._detailRefs = next;
        // Top first: a child's row sits among its parent's steps, which leaving trims.
        for (const r of [...left].reverse()) {
            this._leaveDetail(r);
        }
        for (const r of [...entered, ...resolved]) {
            this._enterDetail(r);
        }
    };

    private _enterDetail(ref: AgentRef): void {
        const row = this._agentRowOf(ref);
        if (row && !row.children?.showAll) {
            this._holdAll(row);
        }
        const agentId = ref.agentId ?? row?.agentId;
        if (agentId && !this._detailRead.has(agentId)) {
            this._detailRead.add(agentId);
            this._loadAgentTranscript(agentId);
        }
    }

    private _leaveDetail(ref: AgentRef): void {
        const row = this._agentRowOf(ref);
        if (row?.children?.showAll) {
            this._mutate(() =>
                this._transcript.update<UiToolEntry>(row.id, (e) => {
                    const items = e.children?.items ?? [];
                    return {
                        ...e,
                        children: {
                            items: items.slice(-3),
                            hasMore: (e.children?.hasMore ?? false) || items.length > 3,
                            showAll: false,
                        },
                    };
                }),
            );
        }
        const agentId = ref.agentId ?? row?.agentId;
        if (agentId) {
            this._detailRead.delete(agentId);
            this._detailRefresh.cancel(agentId);
            this._dropOrphan(agentId);
        }
    }

    /** The top of the detail stack, for the drawer. The same object while nothing in it changed,
     *  so a transcript update elsewhere does not re-render the detail. */
    private get _agentDetail(): AgentDetail | null {
        const top = this._detailRefs[this._detailRefs.length - 1];
        if (!top) {
            this._detailCache = null;
            return null;
        }
        const row = this._agentRowOf(top);
        const agentId = top.agentId ?? row?.agentId;
        const items = row
            ? (row.children?.items ?? EMPTY)
            : ((agentId ? this._detailOrphans.get(agentId) : undefined) ?? EMPTY);
        const loading = agentId ? this._detailLoading.has(agentId) : true;
        const c = this._detailCache;
        if (
            c?.key !== top.key ||
            c.agentId !== agentId ||
            c.items !== items ||
            c.loading !== loading
        ) {
            this._detailCache = { key: top.key, agentId, items, loading };
        }
        return this._detailCache;
    }

    /** Coalesce to one measurement per frame: a scroll fires far more often than it repaints, and
     *  reading scrollHeight on each event is a forced layout for a value that can't have changed
     *  twice in a frame. */
    private _queueJumpUpdate(): void {
        if (this._jumpRaf !== 0) {
            return;
        }
        this._jumpRaf = requestAnimationFrame(() => {
            this._jumpRaf = 0;
            this._updateJump();
        });
    }

    /** Two thresholds, not one: during streaming the distance to the bottom oscillates as content
     *  lands, and a single line would flicker the button in and out on every delta. It takes a
     *  real scroll of 300px to show it, and coming back within 120px to hide it again. */
    private _updateJump(): void {
        const el = this._messagesEl;
        // clientHeight reads 0 while WebView2 is suspended in the background; a distance measured
        // then is meaningless, so leave the button as it is rather than acting on a false.
        if (!el || el.clientHeight === 0) {
            return;
        }
        const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (!this._showJump && distance > 300) {
            this._showJump = true;
        } else if (this._showJump && distance < 120) {
            this._showJump = false;
            this._unseen = false;
        }
    }

    /** True when scrolled at/near the bottom. Gates auto-follow (streaming deltas, new
     *  entries, tool results) so the user isn't yanked down while reading scrolled-up content. */
    private _isNearBottom(threshold = 80): boolean {
        const el = this._messagesEl;
        if (!el) {
            return true;
        }
        return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
    }

    /**
     * Flip the tool-call filter without moving what the user is reading. At the bottom that means
     * staying there. Further up, a row the flip never hides (a message or a thinking block) is
     * held where it was painted, so the same element is there to measure afterwards. Not a user
     * bubble while it is pinned: it stays at the top whatever moves under it.
     *
     * The list is laid out for real meanwhile (the `anchoring` class), or the blocks' size estimates
     * would shift it again the moment they are measured; the anchor is read first, off the layout
     * the user is actually looking at.
     */
    private _onViewModeChanged(mode: ViewMode): void {
        this._openFolds = new Set();
        this._openedWhileLive.clear();
        const el = this._messagesEl;
        // 0 while WebView2 is suspended: there is no reading position to keep.
        if (!el || el.clientHeight === 0) {
            this._viewMode = mode;
            return;
        }
        // A history page still settling re-applies its distance from the bottom whenever a block
        // resizes (which the flip is about to make every block do) and would undo the flip. Only
        // its observer goes: its timer still hands back scroll-behavior and the class.
        for (const ro of this._prependObservers) {
            ro.disconnect();
        }
        if (this._isNearBottom()) {
            this._viewMode = mode;
            this._scrollToBottom('instant');
        } else {
            const { top, bottom } = el.getBoundingClientRect();
            // A pinned bubble has moved down from its resting place, which chat.css's
            // `margin-top: -12px` puts 12px above the top of its section.
            const pinned = (m: HTMLElement): boolean =>
                getComputedStyle(m).position === 'sticky' &&
                m.getBoundingClientRect().top -
                    (m.parentElement?.getBoundingClientRect().top ?? 0) >
                    -11.5;
            const selector = [
                ':scope > .cv-exchange > cv-message',
                ':scope > .cv-exchange > .cv-response > cv-message',
                ':scope > .cv-exchange > .cv-response > cv-thinking',
                ':scope > .cv-exchange > .cv-response > cv-fold-row',
            ].join(', ');
            const candidates = [...el.querySelectorAll<HTMLElement>(selector)].filter(
                (m) => !pinned(m),
            );
            // On screen, held where it was painted. A view of tool rows alone has none: then the
            // next one below lands at the top edge, or failing that the last one above ends there.
            let anchor = candidates.find((m) => {
                const r = m.getBoundingClientRect();
                return r.bottom > top && r.top < bottom;
            });
            let before = anchor?.getBoundingClientRect().top ?? 0;
            if (!anchor) {
                anchor = candidates.find((m) => m.getBoundingClientRect().top >= bottom);
                before = top;
            }
            if (!anchor) {
                anchor = [...candidates]
                    .reverse()
                    .find((m) => m.getBoundingClientRect().bottom <= top);
                before = top - (anchor?.getBoundingClientRect().height ?? 0);
            }
            el.classList.add('anchoring');
            const prevBehavior = el.style.scrollBehavior;
            el.style.scrollBehavior = 'auto';
            this._viewMode = mode;
            void this.updateComplete.then(() => {
                if (anchor?.isConnected) {
                    el.scrollTop += anchor.getBoundingClientRect().top - before;
                }
                requestAnimationFrame(() => {
                    el.style.scrollBehavior = prevBehavior;
                    // A history page still settling owns the class until its own timer lets go.
                    if (!appState.loadingOlder && this._prependObservers.size === 0) {
                        el.classList.remove('anchoring');
                    }
                });
            });
        }
        this._autoFillPages = 0;
        this._fillIfUnscrollable();
    }

    /** Shared history-page processing for both the unprompted load (chat_history_loaded) and
     *  the scroll-up response (getHistory): replay the events to UiEntry and update the paging
     *  state (currentSessionId / oldestLoadedOffset / hasMoreHistory). Returns the replayed list;
     *  the caller decides whether to replace (initial) or prepend (scroll). */
    private _applyHistoryPage(
        data: { sessionId?: string | null; oldestOffset?: number; hasMore?: boolean } | undefined,
        events: HistoryEventDto[],
    ): UiEntry[] {
        const out = this._replayEvents(events);
        if (data?.sessionId) {
            appState.currentSessionId = data.sessionId;
        }
        if (typeof data?.oldestOffset === 'number') {
            appState.oldestLoadedOffset = data.oldestOffset;
        }
        appState.hasMoreHistory = !!data?.hasMore;
        return out;
    }

    /**
     * Prepend a page of older history while keeping the user's reading row fixed.
     *
     * We anchor on the DISTANCE FROM THE BOTTOM (`scrollHeight - scrollTop`), which is invariant
     * to content growing both above (the prepended page) and below (async-rendered markdown /
     * lazy images) the viewport, unlike a one-shot `scrollTop += delta`, which slides as async
     * children settle. It has to be a measure of the list rather than a reference to a node in
     * it: the transcript renders without keys, so Lit rewrites the existing sections in place
     * and the node that was the joint holds different entries after the prepend.
     *
     * That measure is only stable if the list is really laid out, hence the `anchoring` class:
     * see the comment on it below.
     *
     * A ResizeObserver keeps re-applying the anchor while the prepended entries settle, so there
     * are no magic frame counts. It watches the .cv-response blocks: #messages is `flex: 1` so
     * its own box never changes, and content-visibility contains each block's layout inside it,
     * so the section wrapping one does not resize when it is finally measured.
     *
     * `scroll-behavior` is forced to `auto` throughout so the imperative writes aren't swallowed
     * by the smooth animation.
     */
    private _prependWithAnchor(older: UiEntry[]): void {
        const el = this._messagesEl;
        if (!el) {
            this._mutate(() => this._transcript.prepend(older));
            appState.loadingOlder = false;
            return;
        }
        // Lay the whole transcript out for real while we anchor against it. `content-visibility:
        // auto` counts a block that has never been on screen as its contain-intrinsic-size guess,
        // so scrollHeight moves by however wrong those guesses were the moment the blocks are
        // measured: 504px over twelve blocks on a real transcript, which lands straight in the
        // resting position. A class on the scroller rather than inline styles on the blocks:
        // #messages is ours, the blocks belong to Lit and it rewrites them on the next render.
        el.classList.add('anchoring');

        const distFromBottom = el.scrollHeight - el.scrollTop;
        const prevBehavior = el.style.scrollBehavior;
        el.style.scrollBehavior = 'auto';

        const anchor = (): void => {
            el.scrollTop = el.scrollHeight - distFromBottom;
        };

        this._mutate(() => this._transcript.prepend(older));
        // Commit the DOM synchronously and re-anchor in the SAME task, before
        // the browser can paint a frame at the stale scrollTop: that paint is
        // the residual upward flicker. updateComplete then handles the async
        // children that settle over the following frames.
        this.performUpdate();
        anchor();
        void this.updateComplete.then(() => {
            anchor();
            // Re-anchor ONLY when the content height actually changes (async
            // markdown / lazy images settling). Anchoring every
            // frame regardless (as a plain rAF loop would) rewrites scrollTop
            // against sub-pixel readback noise and produces a visible jitter.
            // A ResizeObserver fires precisely on the height changes we care
            // about; a timer just bounds how long we keep listening.
            // On the .cv-response blocks, not on #messages or its sections: the scroller is
            // `flex: 1` so its box never changes, and content-visibility contains the layout of
            // each block inside it: a section does not resize when the block it wraps is finally
            // measured. The blocks are where the height actually moves.
            const ro = new ResizeObserver(() => anchor());
            for (const block of el.querySelectorAll('.cv-response')) {
                ro.observe(block);
            }
            // Registered so a view-mode change can switch it off (_onViewModeChanged).
            this._prependObservers.add(ro);
            window.setTimeout(() => {
                ro.disconnect();
                this._prependObservers.delete(ro);
                el.style.scrollBehavior = prevBehavior;
                el.classList.remove('anchoring');
            }, 1500);
            appState.loadingOlder = false;
            // A page of hidden tool rows can prepend next to nothing: keep going while the list
            // still has nothing to scroll.
            this._fillIfUnscrollable();
        });
    }

    /** One jump, once Lit has flushed. For the streaming path, which lands here on every delta:
     *  the transcript grows by a few lines at a time and there is nothing to chase, so the
     *  catch-up passes below would triple the work for the same result. */
    private _scrollToBottomNow(): void {
        void this.updateComplete.then(() => this._jumpToBottom('instant'));
    }

    private _jumpToBottom(behavior: ScrollBehavior): void {
        const el = this._messagesEl;
        if (el) {
            el.scrollTo({ top: el.scrollHeight, behavior });
        }
    }

    /**
     * Land at the bottom after content the browser is still sizing.
     *
     * Wait for Lit to flush the DOM before measuring scrollHeight: scrolling in a microtask
     * (pre-render) lands short, leaving the last lines cut off. The two catch-up passes absorb
     * what keeps growing after the first paint: that is images (cv-message awaits fetchChatImage),
     * NOT markdown or the diff preview: both are synchronous and already final when Lit is done.
     *
     * `sustainFrames` keeps re-landing for that many frames, for callers that just swapped in a
     * whole page of transcript. Loading it in the caller instead multiplied these three passes by
     * the frame count.
     */
    private _scrollToBottom(behavior: ScrollBehavior = 'smooth', sustainFrames = 0): void {
        void this.updateComplete.then(() => {
            // First pass honours the requested behaviour; the catch-up passes are
            // instant so they don't fight the smooth animation.
            this._jumpToBottom(behavior);
            requestAnimationFrame(() => this._jumpToBottom('instant'));
            setTimeout(() => this._jumpToBottom('instant'), 120);

            let left = sustainFrames;
            const tick = (): void => {
                if (left-- <= 0) {
                    return;
                }
                this._jumpToBottom('instant');
                requestAnimationFrame(tick);
            };
            if (left > 0) {
                requestAnimationFrame(tick);
            }
        });
    }

    /** Contexts for renderEntry/renderSteps, rebuilt only when what they carry changes: one
     *  object per exchange per render would be garbage on every streamed token. */
    private _ctxCache: {
        queued: ReadonlySet<string>;
        folds: ReadonlySet<string>;
        entry: EntryContext;
        steps: [StepsContext, StepsContext]; // [settled, live]
    } | null = null;

    private _contexts() {
        const c = this._ctxCache;
        if (c?.queued === this._queuedUuids && c.folds === this._openFolds) {
            return c;
        }
        const entry: EntryContext = { queuedUuids: this._queuedUuids, containerAgentId: '' };
        const steps = (live: boolean): StepsContext => ({
            ...entry,
            openFolds: this._openFolds,
            live,
            onFoldToggle: this._toggleFold,
        });
        this._ctxCache = {
            queued: this._queuedUuids,
            folds: this._openFolds,
            entry,
            steps: [steps(false), steps(true)],
        };
        return this._ctxCache;
    }

    /** The clicked row is held where it was painted: left to scroll anchoring, the browser may pin
     *  something below it instead (the reply after the run) and the row flies off the top. */
    private _toggleFold = (key: string, live: boolean, row: HTMLElement): void => {
        const el = this._messagesEl;
        const before = row.getBoundingClientRect().top;
        const open = new Set(this._openFolds);
        if (open.delete(key)) {
            this._openedWhileLive.delete(key);
        } else {
            open.add(key);
            if (live) {
                this._openedWhileLive.add(key);
            }
        }
        this._openFolds = open;
        if (!el) {
            return;
        }
        const prevBehavior = el.style.scrollBehavior;
        el.style.scrollBehavior = 'auto';
        void this.updateComplete.then(() => {
            if (row.isConnected) {
                el.scrollTop += row.getBoundingClientRect().top - before;
            }
            requestAnimationFrame(() => (el.style.scrollBehavior = prevBehavior));
        });
    };

    // An exchange = the leading user message(s) then the response (assistant blocks + tool rows).
    // The response and its actions row are wrapped in .cv-response so the row reveals on hovering the
    // RESPONSE only: hovering the user bubble must not light up the response's copy (they're
    // separate turns). Leading user entries render outside that wrapper (each has its own row).
    private renderExchange(group: UiEntry[]) {
        const isUser = (e: UiEntry): boolean => e.kind === 'text' && e.role === 'user';
        let i = 0;
        while (i < group.length && isUser(group[i])) {
            i++;
        }
        const leadUsers = group.slice(0, i);
        // The pending bubbles close the group (pendingLast) without being part of the reply:
        // they are drawn after it and outside its box, whose hover reveals the reply's actions.
        let replyEnd = group.length;
        while (replyEnd > i && isPending(group[replyEnd - 1], this._queuedUuids)) {
            replyEnd--;
        }
        const response = group.slice(i, replyEnd);
        const pending = group.slice(replyEnd);
        const layout = layoutView(
            response,
            this._viewMode,
            this._pendingToolUseId,
            this._openFolds,
        );
        const liveTurn = this._isBusy && group === this._exchanges[this._exchanges.length - 1];
        const { entry: ctx, steps } = this._contexts();
        // A response with nothing left to show is hidden too, or it would keep its size estimate
        // (content-visibility, chat.css); so is an exchange with no user message heading it, since
        // a history page can start on a group of tool rows alone. In Focus a fold row always shows.
        const responseHidden = !layout.focus && response.length > 0 && response.every(layout.hides);
        return html`<section
            class="cv-exchange"
            ?hidden=${leadUsers.length === 0 && pending.length === 0 && responseHidden}
        >
            ${leadUsers.map((e) => renderEntry(e, ctx))}
            ${
                response.length > 0
                    ? html`<div class="cv-response" ?hidden=${responseHidden}>
                          ${renderSteps(response, layout, steps[liveTurn ? 1 : 0])}
                          ${this.renderResponseActions(group)}
                      </div>`
                    : nothing
            }
            ${pending.map((e) => renderEntry(e, ctx))}
        </section>`;
    }

    // One actions row at the end of a whole exchange's response: copy every finished text block
    // (assistant answers AND slash-command outputs like /config) joined + "x ago" (the last block).
    // Nothing while the last assistant block still streams, or with no copyable text (e.g. a bare
    // tool-only response). A slash-result-only exchange (a command with no assistant reply) still
    // gets the row: its output is worth copying.
    //
    // Takes the WHOLE exchange (buildGroups' own array), not renderExchange's local `response`
    // slice: that slice is a fresh array on every render, so keying the cache on it never hit:
    // every pass rebuilt the join. The full group is stable across renders (buildGroups keeps it
    // unless the transcript changes), and filtering by role here picks out the same blocks either
    // way, since a lead user entry never matches assistant/slash-result.
    private renderResponseActions(group: UiEntry[]) {
        const blocks = group.filter(
            (e): e is UiAssistantEntry | UiSlashResultEntry =>
                e.kind === 'text' && (e.role === 'assistant' || e.role === 'slash-result'),
        );
        if (blocks.length === 0) {
            return nothing;
        }
        const last = blocks[blocks.length - 1];
        if (last.role === 'assistant' && last.streaming) {
            return nothing;
        }
        // Joining every block of every exchange on each pass is the kind of work that only shows up
        // once a chat is long. Keyed on the group array, which buildGroups rebuilds whenever the
        // transcript changes and keeps otherwise, so any edit to any block gives a new key.
        let text = this._joinCache.get(group);
        if (text === undefined) {
            text = blocks.map((b) => b.text).join('\n\n');
            this._joinCache.set(group, text);
        }
        const ts = last.timestamp ?? 0;
        // Keyed on the last text block, the one entry both writers can name: `assistantText` has
        // only the message it just closed, and `exchangeEnded` looks the same one up. Keying on the
        // group's last entry instead would miss a turn that ends on a tool row.
        const metrics = this._turnMetrics.get(last.id) ?? null;
        return renderActionsRow(text, ts, '', /* speak */ true, metrics);
    }

    /** File a finished message's token counts against its entry, for the actions row to show.
     *  Called from both paths that build an assistant entry (the live notification and the
     *  history replay) because the JSONL keeps `usage` on the assistant line and a replayed
     *  turn should still show its tokens. Cost and duration ride `result`, which replay has no
     *  line for, so `exchangeEnded` fills those in later when the turn is live. Sub-agent
     *  messages are skipped: their figures belong to the Agent row, not to the exchange. */
    private _seedTurnTokens(entryId: number, d: AssistantTextNotification | null): void {
        if (d?.parentToolUseId || !d?.usage || !appState.ui.showCostAndDuration) {
            return;
        }
        this._turnMetrics.set(entryId, { costUsd: 0, durationMs: 0, usage: d.usage });
    }

    private _onRemoteControl(n: RemoteControlNotification): void {
        appState.remoteControl = {
            status: n.status as 'disconnected' | 'connecting' | 'connected' | 'error',
            url: n.url ?? undefined,
            detail: n.detail ?? undefined,
        };
        // Started by the setting, not asked for: the toolbar indicator says it is on, and the card
        // stays one click away there ("Show link and QR code").
        if (n.status === 'connected' && n.url && !n.autoStarted) {
            this._postRemoteControlCard(n.url);
        }
        if (n.status === 'error' || (n.status === 'disconnected' && n.detail)) {
            this._systemNotices?.push({
                key: REMOTE_CONTROL_ERROR_KEY,
                severity: 'error',
                message: n.detail
                    ? `Remote Control error: ${n.detail}`
                    : 'Remote Control failed to start.',
            });
        } else {
            // A retry that gets past `connecting` answers the previous error, which is sticky
            // and would otherwise sit under the active banner.
            this._systemNotices?.dismissByKey(REMOTE_CONTROL_ERROR_KEY);
        }
    }

    /** The session link and its QR, in the transcript: on connect, and again whenever the toolbar
     *  chip asks. Posting a second card rather than moving the first: the old one belongs to where
     *  the conversation was when it was asked for. */
    private _postRemoteControlCard(url: string): void {
        this._addText<UiRemoteControlEntry>({ role: 'remote-control', text: url });
    }

    private _onShowRemoteLink = (): void => {
        const { status, url } = appState.remoteControl;
        if (status === 'connected' && url) {
            this._postRemoteControlCard(url);
        }
    };

    /** Open the rewind dialog on this session's user messages, newest first: the order the list
     *  is read in, since a rewind is nearly always to something recent. Only messages with a uuid:
     *  it is what addresses a checkpoint, and one without cannot be a target. */
    private _onOpenRewind = (): void => {
        const points: RewindPoint[] = [];
        for (const e of this._transcript.entries) {
            if (e.kind === 'text' && e.role === 'user' && e.uuid) {
                // The stored text carries whatever the composer prepended: the open file, the
                // editor selection. A row reading "<ide_opened_file>The user opened…" identifies
                // nothing: what tells one restore point from another is the prompt itself.
                const text = cleanMessageOnlyText(e.text);
                // Nothing left once the injected blocks are out: the turn was context and no
                // words, so there is no label to put on the row and nothing to recognise it by.
                if (text) {
                    points.push({ uuid: e.uuid, text, timestamp: e.timestamp });
                }
            }
        }
        points.reverse();
        openRewindDialog(points);
    };

    override render() {
        return html`
            <div id="chat-column">
                <!-- Session/system notices at the top of the chat: a dead CLI process (with View logs),
                     CLI informational advisories (a session model this version no longer knows), … .
                     Turn-scoped ones (rate limit, uploads) live above the composer in cv-prompt: each
                     stack owns its own queue and keeps only its own position. -->
                <cv-notice-stack id="system-notices"></cv-notice-stack>

                <div id="messages" aria-live="polite">
                    ${
                        this._transcript.entries.length === 0 && !this._isBusy
                            ? html`<cv-welcome></cv-welcome>`
                            : nothing
                    }
                    ${this._exchanges.map((group) => this.renderExchange(group))}
                    ${
                        // Only the main turn. Sub-agents outliving it are the pill's job: it sits in
                        // the composer with a live count whether or not a turn is running, and its
                        // drawer says WHAT is working, which a spinner cannot. Lighting the spinner
                        // for them would promise a reply that is not coming.
                        this._isBusy && !this._awaitingUser
                            ? html`<cv-spinner .status=${this._status}></cv-spinner>`
                            : nothing
                    }
                    <!-- Last child of the scroller, stuck to its bottom edge: position:sticky keeps it
                         in view without a wrapper. A wrapper would have been cleaner, but cv-app
                         renders into the light DOM, and re-parenting #messages moves nodes Lit holds
                         markers into: the next update then writes a property onto a node that is
                         gone. -->
                    <fluent-button
                        id="jump-to-bottom"
                        shape="circular"
                        size="small"
                        icon-only
                        data-tip="Jump to the latest"
                        aria-label="Jump to the latest"
                        ?hidden=${!this._showJump}
                        ?data-unseen=${this._unseen}
                        @click=${(): void => this._scrollToBottom()}
                    >
                        ${unsafeHTML(ChevronDown16Regular)}
                    </fluent-button>
                </div>

                <div id="composer-area">
                    <cv-permission-banner></cv-permission-banner>
                    <cv-prompt></cv-prompt>
                </div>
            </div>

            <cv-side-drawer
                ?open=${this._agentsOpen}
                .tabs=${this._drawerTabs()}
                active=${this._activeDrawerTab()}
                @toggle=${this._onAgentsDrawerToggle}
                @drawer-tab-change=${this._onDrawerTabChange}
                @side-send=${this._onSideSend}
                @side-stop=${this._onSideStop}
            ></cv-side-drawer>
        `;
    }
}

declare global {
    interface HTMLElementTagNameMap {
        'cv-app': CvApp;
    }
}
