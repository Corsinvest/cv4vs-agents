// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Corsinvest Srl

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftActivityDue, DRAFT_ACTIVITY_INTERVAL_MS } from '../core/prompt-suggestion.ts';

test('interval is ten seconds', () => assert.equal(DRAFT_ACTIVITY_INTERVAL_MS, 10_000));
test('first key while idle is due', () =>
    assert.equal(draftActivityDue('h', false, 1000, null), true));
test('busy is never due', () => assert.equal(draftActivityDue('h', true, 1000, null), false));
test('throttled inside 10 s', () => assert.equal(draftActivityDue('hi', false, 9_999, 0), false));
test('due again at 10 s', () => assert.equal(draftActivityDue('hi', false, 10_000, 0), true));
test('trailing slash command is not due', () =>
    assert.equal(draftActivityDue('run /rev', false, 1000, null), false));
test('bare slash is not due', () => assert.equal(draftActivityDue('/', false, 1000, null), false));
test('slash inside a word is due', () =>
    assert.equal(draftActivityDue('a/b c', false, 1000, null), true));
