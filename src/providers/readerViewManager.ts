import * as vscode from 'vscode';
import type { BookManager } from '../core/bookManager';
import type { HostToWebviewMessage, WebviewToHostMessage } from '../shared/protocol';
import { defaultReaderConfig, type BookMeta } from '../shared/types';
import { buildWebviewHtml } from './webviewHtmlBuilder';

export const sidebarReaderViewId = 'codeReader.sidebarReader';

export class ReaderViewManager implements vscode.WebviewViewProvider, vscode.Disposable {
  private readonly dist: vscode.Uri;
  private view?: vscode.WebviewView;
  private selectedBook?: BookMeta;
  private ready = false;
  private listeners: vscode.Disposable[] = [];

  constructor(extensionUri: vscode.Uri, private readonly books: BookManager) {
    this.dist = vscode.Uri.joinPath(extensionUri, 'dist');
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.dispose();
    this.view = view;
    this.updateResourceRoots();

    this.listeners.push(
      view.onDidDispose(() => this.dispose()),
      view.webview.onDidReceiveMessage((message: WebviewToHostMessage) => {
        if (message?.type === 'READY' && message.payload.target === 'sidebar') {
          this.ready = true;
          void this.sendSelectedBook();
        }
      }),
    );

    view.webview.html = buildWebviewHtml(view.webview, this.dist);
  }

  async openInSidebar(book: BookMeta): Promise<void> {
    this.selectedBook = book;
    this.updateResourceRoots();
    if (this.view) {
      this.view.show(false);
      await this.sendSelectedBook();
    } else {
      await vscode.commands.executeCommand(`${sidebarReaderViewId}.focus`);
    }
  }

  private updateResourceRoots(): void {
    if (!this.view) return;
    this.view.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.dist, ...this.books.getResourceRoots()],
    };
  }

  private async sendSelectedBook(): Promise<void> {
    const { view, selectedBook: book } = this;
    if (!view || !book || !this.ready) return;

    const fileUri = view.webview.asWebviewUri(vscode.Uri.file(book.filePath)).toString();
    const message: HostToWebviewMessage = {
      type: 'OPEN_BOOK',
      payload: { book, fileUri, config: defaultReaderConfig, target: 'sidebar' },
    };
    await view.webview.postMessage(message);
  }

  dispose(): void {
    for (const listener of this.listeners) listener.dispose();
    this.listeners = [];
    this.view = undefined;
    this.ready = false;
  }
}
