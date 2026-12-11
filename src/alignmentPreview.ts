import * as vscode from 'vscode';
import { AlignmentWebviewController } from './webviewController';

/**
 * A live preview of a text document (including unsaved and untitled ones)
 * that re-renders as the document is edited, like the Markdown preview.
 * One preview per document; invoking the command again reveals it.
 */
export class AlignmentPreviewManager implements vscode.Disposable {
  static readonly viewType = 'msaViewer.preview';
  private readonly previews = new Map<string, vscode.WebviewPanel>();

  constructor(private readonly extensionUri: vscode.Uri) {}

  show(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    const existing = this.previews.get(key);
    if (existing) {
      existing.reveal(vscode.ViewColumn.Beside, true);
      return;
    }

    const name = document.uri.path.split('/').pop() || 'alignment';
    const panel = vscode.window.createWebviewPanel(
      AlignmentPreviewManager.viewType,
      `Preview ${name}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { retainContextWhenHidden: true }
    );
    this.previews.set(key, panel);

    const controller = new AlignmentWebviewController(panel.webview, this.extensionUri, document.uri);
    controller.showText(document.getText());

    let timer: ReturnType<typeof setTimeout> | undefined;
    const subs: vscode.Disposable[] = [
      controller,
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.toString() !== key) {
          return;
        }
        if (timer) {
          clearTimeout(timer);
        }
        timer = setTimeout(() => controller.showText(e.document.getText()), 600);
      }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        if (d.uri.toString() === key) {
          panel.dispose();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('msaViewer')) {
          controller.sendConfig();
        }
      }),
    ];

    panel.onDidDispose(() => {
      if (timer) {
        clearTimeout(timer);
      }
      subs.forEach((d) => d.dispose());
      this.previews.delete(key);
    });
  }

  dispose(): void {
    this.previews.forEach((p) => p.dispose());
  }
}
