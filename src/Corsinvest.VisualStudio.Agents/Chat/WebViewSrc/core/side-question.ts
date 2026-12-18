/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

/** One asked side question and how it ended. Never in the transcript nor in the session file:
 *  the CLI answers it from a fork of the context and keeps nothing. */
export interface SideItem {
    id: string;
    question: string;
    kind: 'answer' | 'error' | 'cancelled';
    response?: string;
    /** The model refused and another one answered: the CLI's notice saying so. */
    fallbackNotice?: string;
    error?: string;
    /** When it was asked; `at` is when it ended. */
    askedAt?: number;
    at: number;
}

export interface SidePending {
    id: string;
    question: string;
    askedAt: number;
}

export interface SideQuestionState {
    thread: readonly SideItem[];
    pending: SidePending | null;
    /** An answer arrived while the tab was not on screen. */
    unread: boolean;
    /** The tab exists: the user opened it, or it has something to show. */
    shown: boolean;
}

export const EMPTY_SIDE: SideQuestionState = {
    thread: [],
    pending: null,
    unread: false,
    shown: false,
};

/** What the next question carries: the CLI has no memory of side questions, so the earlier
 *  answers go with it. Errors and cancelled ones had no answer to remember. */
export function historyOf(thread: readonly SideItem[]): { question: string; response: string }[] {
    return thread
        .filter((i) => i.kind === 'answer')
        .map((i) => ({ question: i.question, response: i.response ?? '' }));
}

/** An answer counts only for the question still waiting: one superseded, cleared away or asked
 *  in a session that has since gone lands on nothing. */
export function acceptsAnswer(state: SideQuestionState, id: string): boolean {
    return state.pending?.id === id;
}

const BTW = /^\/btw(?:\s+([\s\S]*))?$/i;

/** `/btw [question]` typed in the composer. The CLI refuses it in stream-json ("isn't available
 *  in this environment"): it is the host's to answer with side_question. */
export function parseBtw(text: string): { question: string } | null {
    const m = BTW.exec(text.trim());
    return m ? { question: (m[1] ?? '').trim() } : null;
}

/** A quoted reply under what the draft already holds, with room below for the question. */
export function appendQuote(draft: string, quote: string): string {
    const head = draft.trimEnd();
    return `${head ? `${head}\n\n` : ''}${quote}\n\n`;
}

/** A side question whose request was rejected before an answer came. The bridge's own timeout is
 *  a failure the user should see; any other rejection (the session changed under it, the bridge
 *  went away) took the question with it. */
export function rejectionItem(id: string, question: string, message: string, at: number): SideItem {
    return message.startsWith('bridge request timeout')
        ? { id, question, kind: 'error', error: 'no answer in time', at }
        : { id, question, kind: 'cancelled', at };
}

/** How long the answer took, 0 when the question's time is unknown. */
export function sideDurationMs(item: SideItem): number {
    return item.askedAt ? item.at - item.askedAt : 0;
}

/** The question still waiting, stopped: by the user, or by a new question taking its place. */
export function stoppedItem(p: SidePending, at: number): SideItem {
    return { id: p.id, question: p.question, kind: 'cancelled', askedAt: p.askedAt, at };
}

/** ↑/↓ through the questions asked, as the composer does with its prompts. `idx` -1 is the
 *  draft; returns the new index, or null when the key is not the history's (the caret moves). */
export function recallStep(count: number, idx: number, dir: -1 | 1): number | null {
    if (dir === -1) {
        return count === 0 ? null : idx === -1 ? count - 1 : Math.max(idx - 1, 0);
    }
    return idx === -1 ? null : idx < count - 1 ? idx + 1 : -1;
}

/** Which drawer tabs show and which is active. The Agents tab stays while it is the one chosen
 *  (an agent's detail may be on screen with no row listed yet), and the tab chosen is the one
 *  shown whenever it exists, so a tab appearing never pulls the user away from the other. */
export function drawerTabState(
    hasAgents: boolean,
    sideShown: boolean,
    chosen: 'agents' | 'btw',
): { agentsVisible: boolean; active: 'agents' | 'btw' } {
    const agentsVisible = hasAgents || !sideShown || chosen === 'agents';
    const active = chosen === 'btw' && sideShown ? 'btw' : agentsVisible ? 'agents' : 'btw';
    return { agentsVisible, active };
}
