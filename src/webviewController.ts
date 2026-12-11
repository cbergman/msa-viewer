import * as vscode from 'vscode';
import { prepareAlignment } from './formats';

/** Messages from the extension host to the webview. */
export type HostMessage =
  | { type: 'loading'; name: string }
  | { type: 'load'; name: string; text: string; sourceFormat: string; config: ViewerConfig }
  | { type: 'error'; name: string; message: string }
  | { type: 'config'; config: ViewerConfig };

/** Messages from the webview to the extension host. */
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'saveFile'; filename: string; dataUrl: string }
  | { type: 'showError'; message: string };

/** User settings (msaViewer.*) forwarded to the webview as defaults. */
export interface ViewerConfig {
  zoomLevel: number;
  aminoAcidColorScheme: string;
  nucleotideColorScheme: string;
  residueColoring: string;
  showLogo: boolean;
  showMinimap: boolean;
  showAnnotations: boolean;
  barplots: string[];
  removeDuplicateSequences: boolean;
}

export function readConfig(): ViewerConfig {
  const c = vscode.workspace.getConfiguration('msaViewer');
  return {
    zoomLevel: c.get<number>('zoomLevel', 12),
    aminoAcidColorScheme: c.get<string>('aminoAcidColorScheme', 'Default'),
    nucleotideColorScheme: c.get<string>('nucleotideColorScheme', 'Default'),
    residueColoring: c.get<string>('residueColoring', 'light'),
    showLogo: c.get<boolean>('showLogo', true),
    showMinimap: c.get<boolean>('showMinimap', true),
    showAnnotations: c.get<boolean>('showAnnotations', true),
    barplots: c.get<string[]>('barplots', ['conservation', 'gaps']),
    removeDuplicateSequences: c.get<boolean>('removeDuplicateSequences', false),
  };
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 32; i++) {
    s += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return s;
}

export function webviewOptions(extensionUri: vscode.Uri): vscode.WebviewOptions {
  return {
    enableScripts: true,
    localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist', 'webview')],
  };
}

function getHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const base = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(base, 'main.js'));
  const av2CssUri = webview.asWebviewUri(vscode.Uri.joinPath(base, 'alignmentviewer.css'));
  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(base, 'main.css'));
  const mediaUri = webview.asWebviewUri(vscode.Uri.joinPath(base, 'media'));
  const nonce = getNonce();

  // - worker-src blob: AlignmentViewer renders minimap tiles in web workers built from blobs
  // - 'unsafe-eval': PixiJS (minimap) compiles shader uniform sync functions at runtime
  // - style-src 'unsafe-inline': react-tooltip injects <style> elements
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}' 'unsafe-eval'`,
    `worker-src blob:`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${av2CssUri}" rel="stylesheet">
  <link href="${cssUri}" rel="stylesheet">
  <title>MSA Viewer</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}">window.__AV2_PUBLIC_URL__ = ${JSON.stringify(mediaUri.toString())};</script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

/**
 * Drives one webview showing one alignment. The source of the text is
 * supplied by the caller (a file on disk, or a live text document).
 */
export class AlignmentWebviewController implements vscode.Disposable {
  private ready = false;
  private last: HostMessage | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly webview: vscode.Webview,
    extensionUri: vscode.Uri,
    /** Used to name exported files and pick the save dialog's folder. */
    private readonly resource: vscode.Uri
  ) {
    webview.options = webviewOptions(extensionUri);
    webview.html = getHtml(webview, extensionUri);
    this.disposables.push(webview.onDidReceiveMessage((m: WebviewMessage) => this.onMessage(m)));
  }

  private get name(): string {
    const parts = this.resource.path.split('/');
    return parts[parts.length - 1] || 'alignment';
  }

  /** Parse/convert the text and send it to the webview. */
  showText(rawText: string): void {
    try {
      const prepared = prepareAlignment(rawText);
      this.post({
        type: 'load',
        name: this.name,
        text: prepared.text,
        sourceFormat: prepared.sourceFormat,
        config: readConfig(),
      });
    } catch (e) {
      this.post({ type: 'error', name: this.name, message: (e as Error).message });
    }
  }

  /** Push changed msaViewer.* settings; the webview applies them to the current view. */
  sendConfig(): void {
    if (this.ready) {
      void this.webview.postMessage({ type: 'config', config: readConfig() } satisfies HostMessage);
    }
  }

  showLoading(): void {
    this.post({ type: 'loading', name: this.name });
  }

  showError(message: string): void {
    this.post({ type: 'error', name: this.name, message });
  }

  private post(msg: HostMessage): void {
    // remember the latest state so a (re)loaded webview can be brought up to date
    this.last = msg;
    if (this.ready) {
      void this.webview.postMessage(msg);
    }
  }

  private async onMessage(msg: WebviewMessage): Promise<void> {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        if (this.last) {
          void this.webview.postMessage(this.last);
        }
        break;
      case 'saveFile':
        await this.saveFile(msg.filename, msg.dataUrl);
        break;
      case 'showError':
        void vscode.window.showErrorMessage(msg.message);
        break;
    }
  }

  private async saveFile(filename: string, dataUrl: string): Promise<void> {
    const comma = dataUrl.indexOf(',');
    if (!dataUrl.startsWith('data:') || comma < 0) {
      void vscode.window.showErrorMessage('MSA Viewer: unsupported export data');
      return;
    }
    const header = dataUrl.slice(0, comma);
    const payload = dataUrl.slice(comma + 1);
    const bytes = header.endsWith(';base64')
      ? Buffer.from(payload, 'base64')
      : Buffer.from(decodeURIComponent(payload), 'utf8');

    const safeName = filename.replace(/[\\/:*?"<>|]/g, '_');
    const defaultUri =
      this.resource.scheme === 'untitled'
        ? undefined
        : vscode.Uri.joinPath(this.resource, '..', safeName);
    const target = await vscode.window.showSaveDialog({
      defaultUri,
      saveLabel: 'Export',
      filters: { 'SVG image': ['svg'], 'All files': ['*'] },
    });
    if (!target) {
      return;
    }
    await vscode.workspace.fs.writeFile(target, bytes);
    const open = 'Open';
    const choice = await vscode.window.showInformationMessage(
      `Exported ${vscode.workspace.asRelativePath(target)}`,
      open
    );
    if (choice === open) {
      await vscode.commands.executeCommand('vscode.open', target);
    }
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }
}
