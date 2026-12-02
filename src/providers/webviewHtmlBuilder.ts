import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { getMessages } from '../shared/i18n';
import type { ReaderLanguage, ViewTarget } from '../shared/types';

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export function buildWebviewHtml(webview: vscode.Webview, dist: vscode.Uri, target: ViewTarget, language: ReaderLanguage): string {
  const messages = getMessages(language);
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
<html lang="${language}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
  <link rel="stylesheet" href="${asset('host.css')}">
  <title>${messages.reader}</title>
</head>
<body data-target="${target}" data-foliate-module="${asset('foliate-js', 'view.js')}">
  <main id="reader" aria-label="${escapeAttribute(messages.bookContent)}"></main>
  <p id="status" role="status">${messages.empty}</p>
  <nav id="navigation" aria-label="${escapeAttribute(messages.navigation)}" hidden>
    <button id="previous" type="button">${messages.previous}</button>
    <button id="next" type="button">${messages.next}</button>
    <button id="contents" type="button">${messages.contents}</button>
    <button id="open-tab" type="button" ${target === 'tab' ? 'hidden' : ''}>${messages.openInEditor}</button>
  </nav>
  <script type="module" nonce="${nonce}" src="${asset('webview.js')}"></script>
</body>
</html>`;
}
