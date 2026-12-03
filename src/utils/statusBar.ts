import * as vscode from 'vscode';
import type { ReaderMessages } from '../shared/i18n';

export class ReaderStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('guichenCodeReader.progress', vscode.StatusBarAlignment.Right, 100);

  constructor(chapterCommand: string) {
    this.item.command = chapterCommand;
  }

  localize(messages: ReaderMessages): void {
    this.item.name = messages.progress;
    this.item.tooltip = messages.jumpToChapter;
  }

  show(progress: number, lineNumber = 1): void {
    this.item.text = `Ln ${lineNumber}, ${(progress * 100).toFixed(1)}%`;
    this.item.show();
  }

  hide(): void {
    this.item.hide();
  }

  dispose(): void {
    this.item.dispose();
  }
}
