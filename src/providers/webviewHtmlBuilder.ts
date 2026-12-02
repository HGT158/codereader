import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ViewTarget } from '../shared/types';

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export function buildWebviewHtml(webview: vscode.Webview, dist: vscode.Uri, target: ViewTarget): string {
  const nonce = randomBytes(16).toString('hex');
  const source = webview.cspSource;
  const csp = [
    "default-src 'none'",
    `frame-src blob: ${source}`,
    `img-src blob: data: ${source}`,
    `connect-src ${source} blob:`,
    `script-src 'nonce-${nonce}' ${source}`,
    `style-src 'unsafe-inline' ${source} blob:`,
    `font-src ${source} blob: data:`,
  ].join('; ');

  const asset = (...parts: string[]) =>
    escapeAttribute(webview.asWebviewUri(vscode.Uri.joinPath(dist, ...parts)).toString());

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
  <link rel="stylesheet" href="${asset('host.css')}">
  <title>Reader</title>
</head>
<body data-target="${target}" data-foliate-module="${asset('foliate-js', 'view.js')}">
  <main id="reader" aria-label="Book content"></main>
  <p id="status" role="status">Import an ebook or select a book from Library.</p>
  <nav id="navigation" aria-label="Book navigation" hidden>
    <button id="previous" type="button">Previous page</button>
    <button id="next" type="button">Next page</button>
    <button id="contents" type="button">Contents</button>
    <button id="open-tab" type="button" ${target === 'tab' ? 'hidden' : ''}>Open in Editor</button>
  </nav>
  <script type="module" nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}
