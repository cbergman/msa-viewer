import * as vscode from 'vscode';
import { AlignmentWebviewController, webviewOptions } from './webviewController';

/** Files larger than this prompt before loading. */
const LARGE_FILE_BYTES = 200 * 1024 * 1024;

class AlignmentDocument implements vscode.CustomDocument {
  constructor(readonly uri: vscode.Uri) {}
  dispose(): void {}
}

/**
 * Read-only custom editor that renders an alignment file with
 * AlignmentViewer 2.0 and reloads it when the file changes on disk.
 */
export class AlignmentEditorProvider implements vscode.CustomReadonlyEditorProvider<AlignmentDocument> {
  static readonly viewType = 'msaViewer.alignment';

  static register(context: vscode.ExtensionContext): vscode.Disposable {
    return vscode.window.registerCustomEditorProvider(
      AlignmentEditorProvider.viewType,
      new AlignmentEditorProvider(context.extensionUri),
      {
        // keeps the rendered alignment (and its scroll position) when the tab is hidden
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: true,
      }
    );
  }

  constructor(private readonly extensionUri: vscode.Uri) {}

  openCustomDocument(uri: vscode.Uri): AlignmentDocument {
    return new AlignmentDocument(uri);
  }

  async resolveCustomEditor(document: AlignmentDocument, panel: vscode.WebviewPanel): Promise<void> {
    panel.webview.options = webviewOptions(this.extensionUri);
    const controller = new AlignmentWebviewController(panel.webview, this.extensionUri, document.uri);
    const disposables: vscode.Disposable[] = [controller];

    let confirmedLarge = false;
    const load = async () => {
      controller.showLoading();
      try {
        const stat = await vscode.workspace.fs.stat(document.uri);
        if (stat.size > LARGE_FILE_BYTES && !confirmedLarge) {
          const mb = Math.round(stat.size / (1024 * 1024));
          const choice = await vscode.window.showWarningMessage(
            `${document.uri.path.split('/').pop()} is ${mb} MB. Rendering it may be slow and use a lot of memory.`,
            'Open anyway'
          );
          if (choice !== 'Open anyway') {
            controller.showError(`File not loaded (${mb} MB).`);
            return;
          }
          confirmedLarge = true;
        }
        const bytes = await vscode.workspace.fs.readFile(document.uri);
        controller.showText(new TextDecoder('utf-8').decode(bytes));
      } catch (e) {
        controller.showError(`Could not read file: ${(e as Error).message}`);
      }
    };

    // reload when the file changes on disk (debounced: aligners often write in chunks)
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleReload = () => {
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => void load(), 500);
    };
    const dir = vscode.Uri.joinPath(document.uri, '..');
    const base = document.uri.path.split('/').pop()!;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(dir, base));
    disposables.push(watcher, watcher.onDidChange(scheduleReload), watcher.onDidCreate(scheduleReload));

    disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('msaViewer')) {
          controller.sendConfig();
        }
      })
    );

    panel.onDidDispose(() => {
      if (timer) {
        clearTimeout(timer);
      }
      disposables.forEach((d) => d.dispose());
    });

    await load();
  }
}
