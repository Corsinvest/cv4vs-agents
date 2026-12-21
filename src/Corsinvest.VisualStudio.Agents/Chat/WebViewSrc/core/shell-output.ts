/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
import type { TaskOutputResponse } from './types';

/** VS Code's agent map polls at the same pace. */
export const POLL_MS = 1000;
/** Errors in a row before the detail gives up: a CLI without get_task_output answers every
 *  request with one, and must not be asked forever. */
export const MAX_FAILURES = 3;

export interface ShellOutputState {
    /** null until the first answer: '' is an answer (nothing printed yet). */
    text: string | null;
    totalBytes: number;
    truncated: boolean;
    failed: boolean;
}

/** The tail of one background shell's output, asked of the CLI while its detail is open. A
 *  request goes out only once the previous one has answered, so a slow CLI is never queued up. */
export class ShellOutputPoller {
    private _taskId = '';
    private _running = false;
    /** Bumped by every restart: an answer from an older generation is dropped. */
    private _gen = 0;
    private _timer: unknown = null;
    private _failures = 0;
    private _state: ShellOutputState = {
        text: null,
        totalBytes: 0,
        truncated: false,
        failed: false,
    };

    private readonly _fetch: (taskId: string) => Promise<TaskOutputResponse>;
    private readonly _onChange: (s: ShellOutputState) => void;
    private readonly _schedule: (fn: () => void, ms: number) => unknown;
    private readonly _cancel: (h: unknown) => void;

    constructor(
        fetch: (taskId: string) => Promise<TaskOutputResponse>,
        onChange: (s: ShellOutputState) => void,
        schedule: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
        cancel: (h: unknown) => void = (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    ) {
        this._fetch = fetch;
        this._onChange = onChange;
        this._schedule = schedule;
        this._cancel = cancel;
    }

    start(taskId: string, running: boolean): void {
        this.stop();
        this._taskId = taskId;
        this._running = running;
        this._failures = 0;
        this._state = { text: null, totalBytes: 0, truncated: false, failed: false };
        this._fetchNow();
    }

    /** The task left the list: one last fetch, then no more. An answer still in flight may
     *  predate the end, so it is dropped in favour of the new one. */
    ended(): void {
        if (!this._running) {
            return;
        }
        this._running = false;
        this._clearTimer();
        this._gen++;
        this._fetchNow();
    }

    stop(): void {
        this._running = false;
        this._gen++;
        this._clearTimer();
    }

    private _clearTimer(): void {
        if (this._timer !== null) {
            this._cancel(this._timer);
            this._timer = null;
        }
    }

    private _fetchNow(): void {
        const gen = this._gen;
        this._fetch(this._taskId).then(
            (r) => {
                if (gen !== this._gen) {
                    return;
                }
                this._failures = 0;
                this._emit({
                    text: r.output,
                    totalBytes: r.totalBytes,
                    truncated: r.truncated,
                    failed: false,
                });
                this._next();
            },
            () => {
                if (gen !== this._gen) {
                    return;
                }
                // Not running means this was the last fetch: nothing would ever follow it.
                if (++this._failures >= MAX_FAILURES || !this._running) {
                    this._running = false;
                    this._emit({ ...this._state, failed: true });
                    return;
                }
                this._next();
            },
        );
    }

    private _next(): void {
        if (this._running) {
            this._timer = this._schedule(() => {
                this._timer = null;
                this._fetchNow();
            }, POLL_MS);
        }
    }

    private _emit(s: ShellOutputState): void {
        this._state = s;
        this._onChange(s);
    }
}

export type ShellPollStep = 'stop' | 'pause' | 'start' | 'resume' | 'ended' | 'none';

/** What the poller of the shell detail should do now. `visible` is false when nobody can see the
 *  output: the page is hidden, or the drawer shows another tab (whose content stays rendered). */
export function shellPollStep(o: {
    /** The shell whose detail is open, null when none is. */
    shellTaskId: string | null;
    /** The shell the poller was started for, null when stopped. */
    polledTaskId: string | null;
    paused: boolean;
    visible: boolean;
    /** The task is still in the CLI's background list. */
    running: boolean;
}): ShellPollStep {
    if (o.shellTaskId === null) {
        return o.polledTaskId === null ? 'none' : 'stop';
    }
    if (!o.visible) {
        return o.paused ? 'none' : 'pause';
    }
    if (o.polledTaskId !== o.shellTaskId) {
        return 'start';
    }
    if (o.paused) {
        return 'resume';
    }
    return o.running ? 'none' : 'ended';
}
