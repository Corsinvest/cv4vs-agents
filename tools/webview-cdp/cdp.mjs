/*
 * SPDX-FileCopyrightText: Copyright Corsinvest Srl
 * SPDX-License-Identifier: GPL-3.0-only
 */
// Evaluate JavaScript in a chat page of the experimental instance, over the DevTools port that
// WebViewBridge opens when a debugger is attached (F5). Prints the value, or the exception.
//
//   node tools/webview-cdp/cdp.mjs "cv.dump()"
//   node tools/webview-cdp/cdp.mjs "document.querySelector('cv-prompt').setComposerTextAndSubmit('hi')"
//
// Env: CDP_PORT (default: read from the Exp profile's DevToolsActivePort),
//      CDP_PAGE (substring of the page title, e.g. "Chat 2"; default: the first chat page).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const expr = process.argv[2];
if (!expr) {
    console.error('usage: node cdp.mjs "<expression>"');
    process.exit(2);
}

const portFile = join(process.env.LOCALAPPDATA, 'Corsinvest', 'cv4vs-agents', 'WebView2-Exp', 'EBWebView', 'DevToolsActivePort');
let port = process.env.CDP_PORT;
if (!port) {
    try {
        port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
    } catch {
        console.error(`no DevTools port: ${portFile} is missing. Start the Exp with F5 and open a chat.`);
        process.exit(1);
    }
}

// The file outlives the browser that wrote it, so a closed Exp leaves a port nobody listens on.
const pages = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json())
    .catch(() => {
        console.error(`nothing listens on port ${port}: the Exp or its chat is closed.`);
        process.exit(1);
    });
const page = pages.find(
    (t) => t.type === 'page' && t.url.includes('cv4vs.invalid') && (!process.env.CDP_PAGE || t.title.includes(process.env.CDP_PAGE)),
);
if (!page) {
    console.error('no chat page on port ' + port + ': ' + pages.map((t) => t.title).join(', '));
    process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
ws.send(
    JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: expr, awaitPromise: true, returnByValue: true },
    }),
);
ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id !== 1) return;
    const r = m.result?.result;
    if (m.result?.exceptionDetails) {
        console.log('EXCEPTION', m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails.text);
    } else {
        console.log(typeof r?.value === 'string' ? r.value : JSON.stringify(r?.value ?? r, null, 2));
    }
    ws.close();
    process.exit(0);
});
