// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Corsinvest Srl

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldedModels } from '../core/ai-models.ts';
import type { ModelInfoDto } from '../core/types.ts';

function row(value: string, overflow = false, disabled = false): ModelInfoDto {
    return {
        value,
        resolvedModel: value,
        displayName: value,
        description: '',
        supportsEffort: false,
        supportedEffortLevels: [],
        supportsFastMode: false,
        supportsAdaptiveThinking: false,
        supportsAutoMode: false,
        disabled,
        overflow,
    };
}

// The shape CLI 2.1.358 sent on `initialize`: current models first, the older ones marked.
const SERVED = [
    row('default'),
    row('opus'),
    row('haiku'),
    row('opus-4-8', true),
    row('opus-4-7', true),
];

test('folds the rows the CLI marks overflow', () => {
    assert.deepEqual([...foldedModels(SERVED, ['default'])], ['opus-4-8', 'opus-4-7']);
});

test('keeps the current model in view even when it is an older one', () => {
    assert.deepEqual([...foldedModels(SERVED, ['opus-4-8'])], []);
});

test('does not fold a single row', () => {
    const rows = [row('default'), row('opus'), row('opus-4-8', true)];
    assert.equal(foldedModels(rows, ['default']).size, 0);
});

test('does not fold when fewer than two selectable rows would stay in view', () => {
    const rows = [row('default'), row('sonnet', false, true), row('a', true), row('b', true)];
    assert.equal(foldedModels(rows, ['default']).size, 0);
});

test('folds nothing on a list with no overflow rows', () => {
    assert.equal(foldedModels([row('default'), row('opus')], ['default']).size, 0);
});
