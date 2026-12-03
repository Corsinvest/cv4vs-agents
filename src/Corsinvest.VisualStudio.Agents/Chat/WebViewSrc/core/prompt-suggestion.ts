/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */

/**
 * When the composer tells the CLI that someone is typing (`prompt_draft_activity`). Between turns
 * the CLI may use the time to warm the next request; during a turn it ignores it, so a busy
 * composer sends nothing. The interval is the one the CLI's schema asks for.
 */
export const DRAFT_ACTIVITY_INTERVAL_MS = 10_000;

// A draft ending in a slash command is not a prompt yet (same rule as the VS Code extension).
const TRAILING_SLASH_COMMAND = /(?:^|\s)\/\S*\s*$/;

export function draftActivityDue(
    text: string,
    isBusy: boolean,
    now: number,
    lastSentAt: number | null,
): boolean {
    if (isBusy || TRAILING_SLASH_COMMAND.test(text)) {
        return false;
    }
    return lastSentAt === null || now - lastSentAt >= DRAFT_ACTIVITY_INTERVAL_MS;
}
