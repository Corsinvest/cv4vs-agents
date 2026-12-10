// SPDX-FileCopyrightText: Copyright Corsinvest Srl
// SPDX-License-Identifier: GPL-3.0-only

// Gives the chat pane back its own size, if a capture run stopped before it could.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const browser = await chromium.connectOverCDP(process.env.CV4VS_CDP ?? 'http://127.0.0.1:9222');
for (const page of browser.contexts().flatMap(a => a.pages()).filter(a => a.url().includes('cv4vs.invalid'))) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
}
process.exit(0);
