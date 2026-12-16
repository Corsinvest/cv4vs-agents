/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// When the gauge asks the CLI for its window and auto-compact point. Not on every turn: they
// follow the model and the CLI's settings, not the conversation. get_context_usage counts tokens
// through the API, so it is read only when the answer can have changed.

import { compactPointFrom } from './ai-models';
import { fetchContextUsage } from './lazy';
import { logger } from './logger';
import { state } from './state';

// Before the first turn of a process the CLI has not loaded the experiment that can lower the
// window: it answers with the model's default, then with the lowered window once a turn has run.
let rereadAfterFirstTurn = false;

/** Read the window and threshold now. A failed reading leaves the previous values. */
export function refreshCompactPoint(): Promise<void> {
    return fetchContextUsage()
        .then((r) => {
            const p = compactPointFrom(r);
            if (p.window > 0) {
                state.contextWindow = p.window;
                state.compactThreshold = p.threshold;
            }
        })
        .catch((err) => logger.warn('[gauge] get_context_usage failed', err));
}

/** A new CLI process: read now, and once more after its first turn. */
export function onProcessStarted(): void {
    rereadAfterFirstTurn = true;
    void refreshCompactPoint();
}

/** Also covers a cli_started that went out before the page was listening: nothing known yet. */
export function onTurnEnded(): void {
    if (rereadAfterFirstTurn || state.contextWindow <= 0) {
        rereadAfterFirstTurn = false;
        void refreshCompactPoint();
    }
}
