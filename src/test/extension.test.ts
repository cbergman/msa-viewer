// Integration tests: run inside a VS Code instance with `npm test`
// (needs a display; on a headless Linux server use xvfb-run).
// The format converters have fast unit tests in formats.test.ts (`npm run test:unit`).
import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';

const FIXTURES = path.join(__dirname, '..', '..', 'test-fixtures');

suite('MSA Viewer extension', () => {
  test('registers its commands', async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON.name === 'msa-viewer');
    assert.ok(ext, 'extension not found');
    await ext.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const c of ['msaViewer.open', 'msaViewer.preview', 'msaViewer.openAsText']) {
      assert.ok(commands.includes(c), `${c} not registered`);
    }
  });

  test('opens an alignment in the custom editor', async () => {
    const uri = vscode.Uri.file(path.join(FIXTURES, 'example.aln'));
    await vscode.commands.executeCommand('msaViewer.open', uri);
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    assert.ok(input instanceof vscode.TabInputCustom);
    assert.strictEqual(input.viewType, 'msaViewer.alignment');
    assert.strictEqual(input.uri.fsPath, uri.fsPath);
  });
});
