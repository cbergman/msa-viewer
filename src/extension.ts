import * as vscode from 'vscode';
import { AlignmentEditorProvider } from './alignmentEditorProvider';
import { AlignmentPreviewManager } from './alignmentPreview';

export function activate(context: vscode.ExtensionContext) {
  const previews = new AlignmentPreviewManager(context.extensionUri);

  context.subscriptions.push(
    AlignmentEditorProvider.register(context),
    previews,

    // Open a file on disk in the alignment viewer (explorer / editor title / palette).
    vscode.commands.registerCommand('msaViewer.open', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target || target.scheme === 'untitled') {
        if (vscode.window.activeTextEditor) {
          previews.show(vscode.window.activeTextEditor.document);
          return;
        }
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'View alignment',
          filters: {
            Alignments: ['fasta', 'fa', 'fas', 'fna', 'faa', 'ffn', 'afa', 'afasta', 'mfa', 'a2m',
              'sto', 'stk', 'sth', 'stockholm', 'aln', 'clw', 'clustal', 'phy', 'phylip'],
            'All files': ['*'],
          },
        });
        if (!picked?.length) {
          return;
        }
        await vscode.commands.executeCommand('vscode.openWith', picked[0], AlignmentEditorProvider.viewType);
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, AlignmentEditorProvider.viewType);
    }),

    // Live preview of the active text editor, updated as it is edited.
    vscode.commands.registerCommand('msaViewer.preview', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        void vscode.window.showInformationMessage('MSA Viewer: open an alignment in a text editor first.');
        return;
      }
      previews.show(editor.document);
    }),

    // Reopen an alignment shown in the viewer as plain text.
    vscode.commands.registerCommand('msaViewer.openAsText', async (uri?: vscode.Uri) => {
      const target = uri ?? activeCustomEditorUri();
      if (target) {
        await vscode.commands.executeCommand('vscode.openWith', target, 'default');
      }
    })
  );
}

function activeCustomEditorUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputCustom ? input.uri : undefined;
}

export function deactivate() {}
