// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Corsinvest Srl

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { autoCompactWindow, compactPointFrom, remainingPercent } from '../core/ai-models.ts';
import { state as appState } from '../core/state.ts';
import type { ContextUsageDto } from '../core/types.ts';

// Figures as the CLI 2.1.347 answered them: a 1M model the experiment lowered to 400k.
const LOWERED = { maxTokens: 400_000, autoCompactThreshold: 367_000, isAutoCompactEnabled: true };

function used(input: number): ContextUsageDto {
    return {
        inputTokens: input,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        cacheTtl: '',
    };
}

beforeEach(() => {
    appState.contextWindow = 0;
    appState.compactThreshold = 0;
});

test('compactPointFrom: takes the window and the threshold as the CLI gives them', () => {
    assert.deepEqual(compactPointFrom(LOWERED), { window: 400_000, threshold: 367_000 });
});

test('compactPointFrom: auto-compact off has no threshold', () => {
    assert.deepEqual(compactPointFrom({ ...LOWERED, isAutoCompactEnabled: false }), {
        window: 400_000,
        threshold: 0,
    });
});

test('compactPointFrom: nothing to read is nothing known', () => {
    assert.deepEqual(compactPointFrom(null), { window: 0, threshold: 0 });
    assert.deepEqual(compactPointFrom({}), { window: 0, threshold: 0 });
});

test('autoCompactWindow: the threshold, not the window', () => {
    appState.contextWindow = 400_000;
    appState.compactThreshold = 367_000;
    assert.equal(autoCompactWindow(), 367_000);
});

test('autoCompactWindow: the whole window when auto-compact is off', () => {
    appState.contextWindow = 400_000;
    assert.equal(autoCompactWindow(), 400_000);
});

test('remainingPercent: share of the threshold still free', () => {
    appState.contextWindow = 400_000;
    appState.compactThreshold = 367_000;
    assert.equal(Math.round(remainingPercent(used(91_750))), 75);
});

test('remainingPercent: full until anything is known', () => {
    assert.equal(remainingPercent(used(91_750)), 100);
});
