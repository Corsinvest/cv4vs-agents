/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// Shared WebView state: a Proxy over a private data object. Read/write via
// natural property syntax; writes notify subscribers (state.on), skipping
// no-op assignments. Defaults below mirror AgentsOptions.cs (most fields
// arrive via the host `init` payload): keep the two in sync.

import { EMPTY_SIDE, type SideQuestionState } from './side-question';
import type {
    ContextUsageDto,
    SessionTokensDto,
    EffortLevelDto,
    IdeContextNotification,
    ModelInfoDto,
    PendingPermission,
    PermissionMode,
    SlashCommandDto,
    SubagentSummaryDto,
    SubagentTask,
    Theme,
    VsOptionsDto,
} from './types';
import { PERMISSION_MODE } from './types';

export interface AppState {
    workingDirectory: string;
    currentModel: string | null;
    permissionMode: PermissionMode;
    /** Command list from the CLI's `initialize` catalogue / `commands_changed`
     *  (name + description + hint + aliases). Empty until it arrives; drives the `/` menu. */
    slashCommands: SlashCommandDto[];
    theme: Theme;
    /** Reasoning effort level for the Model menu slider. */
    effortLevel: EffortLevelDto;
    /** Ultracode flag (Model menu toggle): on or off at any effort level. */
    ultracodeEnabled: boolean;
    /** Extended thinking on/off (Model menu toggle). */
    thinkingEnabled: boolean;
    /** Host built in DEBUG (developer running under VS); false in Release. */
    inDev: boolean;
    /** Fast mode on/off (Model menu toggle). */
    fastMode: boolean;
    /** remoteControlAtStartup as the user set it for this profile (the / menu switch). */
    remoteControlAtStartup: boolean;
    /** false when the CLI says Remote Control is not available: the switch is hidden. */
    remoteControlAvailable: boolean;
    /** Auto-switch model when a message is flagged (Model menu toggle). */
    switchModelsOnFlag: boolean;
    /** An org policy (CLI settings) forbids the bypass mode → the selector must not offer it. */
    bypassPermissionsDisabled: boolean;
    /** Remote Control: mirrors what the host tells us: the CLI never reports it back, so it
     *  resets on every respawn. */
    remoteControl: {
        status: 'disconnected' | 'connecting' | 'connected' | 'error';
        url?: string;
        detail?: string;
    };

    isBusy: boolean;
    // Raw CLI work status (system/status): "compacting" while compacting, "" otherwise. The spinner
    // maps known values to a fixed label (compacting → "Compacting…"), else the random working verb.
    status: string;
    pendingPermission: PendingPermission | null;
    initialized: boolean;
    // Active sub-agents, mirrored from cv-app's Map for cross-component access.
    subagentTasks: SubagentTask[];
    // Background shell commands running, for the pill: they open the drawer as agents do.
    shellTaskCount: number;
    // The side questions (/btw) of this pane: cv-app writes it, the pill and the drawer read it.
    sideQuestion: SideQuestionState;
    // The side box's text, on a key of its own: only cv-side-question re-renders on it, where a
    // change of sideQuestion re-renders the whole chat, once per keystroke.
    sideQuestionDraft: string;
    // Uuids of messages sent while a turn was running and not read by the CLI yet. Mirrored from
    // pendingPrompts, which keeps the payloads themselves (text + attachments): cv-app needs only
    // the uuids, to fade a bubble the model does not have yet and draw it below the reply.
    queuedUuids: string[];

    // History paging (scroll-up fetches older pages on demand):
    // - currentSessionId tags pages so out-of-order replies for a replaced session are dropped.
    // - oldestLoadedOffset: byte offset of oldest held message, sent as next beforeOffset.
    // - hasMoreHistory: false once the host reaches the start of the JSONL.
    // - loadingOlder: in-flight lock debouncing repeated scroll triggers.
    currentSessionId: string | null;
    oldestLoadedOffset: number;
    hasMoreHistory: boolean;
    loadingOlder: boolean;

    // Sub-agents the session had on disk, listed when it loads or resumes (empty until then).
    pastSubagents: SubagentSummaryDto[];

    // Token usage of the most recent main-thread assistant message (NOT
    // sub-agents), in the CLI wire format. `null` until the first one arrives.
    contextUsage: ContextUsageDto | null;

    // What the session has consumed so far, from the last turn's result. `null` until a turn of
    // this process has ended: a resumed session's history carries no such total.
    sessionTokens: SessionTokensDto | null;

    // When the cache behind `contextUsage` was written (epoch ms): the carrying message's own
    // timestamp, not arrival time: a resumed session replays old messages, and stamping those on
    // arrival would report a days-cold cache as fresh.
    cacheAnchorMs: number | null;

    // Set by a compaction, cleared by the next reply's usage: in between, the cache holds the
    // conversation as it was before the summary replaced it, and the next message re-caches it.
    cacheCompactedMs: number | null;

    // Model catalogue from the CLI (`chat_models`); drives the picker and the
    // effort slider. Includes disabled models. Empty until the first init.
    models: ModelInfoDto[];
    // The window the CLI works with and the point it auto-compacts at, both from
    // get_context_usage (core/compact-point.ts): not the model's window from modelUsage, which
    // knows nothing of a window the CLI lowers. 0 = not known yet; a threshold of 0 with a known
    // window means auto-compact is off.
    contextWindow: number;
    compactThreshold: number;

    // IDE context: driven by `ide_selection_changed` from the host.
    // `ideContextEnabled` is the eye-toggle on the badge: when false the
    // badge is hidden and the next prompt won't carry an <ide_*> tag.
    ideContext: IdeContextNotification | null;
    ideContextEnabled: boolean;

    // UI options from the C# Options page, as one group (the init payload's
    // `vsOptions` block, also re-pushed via `vs_settings`). Read at render time
    // (not observed per-field). Adding an option = one field in VsOptionsDto, nothing here.
    ui: VsOptionsDto;
}

type Listener<T> = (value: T) => void;
type OnFn<T extends object> = <K extends keyof T>(key: K, fn: Listener<T[K]>) => () => void;

/**
 * Internal store: holds the private data, dispatches change notifications.
 * Consumers don't touch this directly: they go through the Proxy below.
 */
class StoreImpl<T extends object> {
    private _data: T;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private _subs = new Map<keyof T, Set<Listener<any>>>();

    constructor(initial: T) {
        this._data = { ...initial };
    }

    _read<K extends keyof T>(key: K): T[K] {
        return this._data[key];
    }

    /** Skips work and skips notify on no-op. */
    _write<K extends keyof T>(key: K, value: T[K]): void {
        if (this._data[key] === value) {
            return;
        }
        this._data[key] = value;
        const subs = this._subs.get(key);
        if (!subs) {
            return;
        }
        for (const fn of subs) {
            try {
                fn(value);
            } catch (e) {
                console.error(`[state.on:${String(key)}]`, e);
            }
        }
    }

    /**
     * Subscribe to changes of a key. Returns an unsubscribe function.
     * The callback is NOT invoked with the current value; only with
     * future changes; read `state.<key>` if you need the current value.
     */
    on: OnFn<T> = (key, fn) => {
        let s = this._subs.get(key);
        if (!s) {
            s = new Set();
            this._subs.set(key, s);
        }
        s.add(fn);
        return () => {
            s!.delete(fn);
        };
    };
}

/**
 * Public store type: every AppState field is directly accessible (read/
 * write) plus the `on` subscribe method.
 */
type Store<T extends object> = T & { on: OnFn<T> };

const _impl = new StoreImpl<AppState>({
    workingDirectory: '',
    currentModel: null,
    permissionMode: PERMISSION_MODE.default,
    slashCommands: [],
    theme: 'dark',
    effortLevel: 'high',
    ultracodeEnabled: false,
    thinkingEnabled: false,
    inDev: false,
    fastMode: false,
    remoteControlAtStartup: false,
    remoteControlAvailable: true,
    switchModelsOnFlag: true, // permissive until get_settings says otherwise
    bypassPermissionsDisabled: false, // permissive until the CLI says otherwise
    remoteControl: { status: 'disconnected' },

    isBusy: false,
    status: '',
    pendingPermission: null,
    initialized: false,
    subagentTasks: [],
    shellTaskCount: 0,
    sideQuestion: EMPTY_SIDE,
    sideQuestionDraft: '',
    queuedUuids: [],

    currentSessionId: null,
    oldestLoadedOffset: -1,
    hasMoreHistory: false,
    loadingOlder: false,
    pastSubagents: [],
    contextUsage: null,
    sessionTokens: null,
    cacheAnchorMs: null,
    cacheCompactedMs: null,
    models: [],
    contextWindow: 0,
    compactThreshold: 0,

    ideContext: null,
    ideContextEnabled: true,

    ui: {
        showCostAndDuration: false,
        previewLines: 3,
        collapseTools: false,
        viewMode: 'full',
        chatFontSize: 13,
        showRelativePaths: true,
        stickyUserMessages: true,
        showInlineToolErrors: false,
        useCtrlEnterToSend: false,
        spellCheckComposer: false,
        allowDangerouslySkipPermissions: false,
        fileCheckpoints: false,
        sendSelectionText: false,
        allowedUploadExtensions: [],
        extraLinkableExtensions: [],
        appVersion: '',
        appCopyright: '',
        logLevel: 0,
        perfEnabled: false,
    },
});

export const state: Store<AppState> = new Proxy(_impl, {
    get(target, key) {
        if (key === 'on') {
            return target.on;
        }
        return target._read(key as keyof AppState);
    },
    set(target, key, value) {
        target._write(key as keyof AppState, value);
        return true;
    },
}) as unknown as Store<AppState>;
