# MSA Viewer

View multiple sequence alignments inside VS Code with
[AlignmentViewer 2.0](https://github.com/sanderlab/AlignmentViewer2.0)
(Gauthier, Su, Diamantoukos & Sander; MIT license).

## Install

1. Download `msa-viewer-<version>.vsix` from the [latest release](https://github.com/cbergman/msa-viewer/releases/latest).
2. In VS Code, open the Command Palette and run **Extensions: Install from VSIX…**, then pick the file.

   Or from a terminal:

   ```sh
   code --install-extension msa-viewer-0.1.0.vsix
   # code-server:
   code-server --install-extension msa-viewer-0.1.0.vsix
   ```

3. Reload the window if the extension does not appear (Command Palette → **Developer: Reload Window**).

To build the package yourself instead, see [Development](#development).

## Features

- **Custom editor** for alignment files: right-click a file → *Open in MSA Viewer*,
  or *Open With… → MSA Viewer*. Reloads automatically when the file changes on disk.
- **Live preview** of the text you are editing (also works for unsaved and untitled
  documents): *MSA Viewer: Preview Alignment to the Side*, or the preview button in the
  editor title bar.
- Everything AlignmentViewer 2.0 provides: sequence logo, consensus and query rows,
  conservation / entropy / KL-divergence / gap bar plots, minimap, sequence search,
  sorting by Hamming distance or BLOSUM62 score, and 12 amino acid and 3 nucleotide color schemes.
- **Formats**: aligned FASTA / A2M and Stockholm (parsed by AlignmentViewer), plus
  Clustal (`.aln`, also MUSCLE / T-Coffee / MAFFT Clustal output) and PHYLIP
  (sequential or interleaved, relaxed or strict 10-character names), which are converted
  to FASTA on load. The format is detected from the file's content, not its extension.
- Nucleotide vs. amino acid is detected automatically (≥90% A/C/G/T/U/N letters means
  nucleotide), and you can override it.
- **SVG export** of the visible rows or the whole alignment, through a save dialog.

## Usage

| Action | How |
| --- | --- |
| Open a file in the viewer | Explorer context menu → *Open in MSA Viewer* |
| Preview the current text editor | Editor title bar preview button, or Command Palette → *MSA Viewer: Preview Alignment to the Side* |
| Back to the text | Editor title bar → *Reopen as Text* |
| Zoom | Toolbar −/+ or Ctrl/Cmd + `=` / `-` |
| Search | Toolbar *Search* or Ctrl/Cmd+F inside the viewer |
| Logo, minimap, plots, residue coloring | Toolbar → *Options* |

To always open, for example, `.aln` and `.sto` files in the viewer, add this to your settings:

```json
"workbench.editorAssociations": {
  "*.aln": "msaViewer.alignment",
  "*.sto": "msaViewer.alignment"
}
```

FASTA files open as text by default, because many FASTA files are not alignments.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `msaViewer.zoomLevel` | `12` | Initial residue font size (6–20) |
| `msaViewer.aminoAcidColorScheme` | `Default` | Clustal, Zappo, Taylor, Hydrophobicity, … |
| `msaViewer.nucleotideColorScheme` | `Default` | `Default`, `Nucleotide`, `Purine` |
| `msaViewer.residueColoring` | `light` | `light`, `dark`, `lettersonly` |
| `msaViewer.showLogo` / `showMinimap` / `showAnnotations` | `true` | Panels shown initially |
| `msaViewer.barplots` | `["conservation","gaps"]` | Also `entropy`, `kullback-leibler-divergence` |
| `msaViewer.removeDuplicateSequences` | `false` | Collapse identical sequences on load |

Changes made in the toolbar apply to that viewer only. Changing a setting updates every open viewer.

## Limitations

- Read-only: the viewer does not edit alignments.
- All sequences must be the same length. Unaligned FASTA and A3M (lowercase insertions)
  are reported as errors.
- SVG export is done by AlignmentViewer on the UI thread and writes one element per residue.
  Above 250,000 residues the viewer asks before starting. Expect minutes and files of tens of MB
  for wide alignments.
- AlignmentViewer's color schemes assume a light background, so the alignment area stays
  white in dark themes.

## Development

Requires Node.js 18 or later. Scaffolded with `yo code`
([Your First Extension](https://code.visualstudio.com/api/get-started/your-first-extension)).

```sh
npm install
npm run compile        # type-check (extension + webview), lint, bundle into dist/
npm run watch          # rebuild on change
npm run test:unit      # format converter tests (no VS Code needed)
npm test               # integration tests in a downloaded VS Code (needs a display)
npx vsce package       # build msa-viewer-<version>.vsix
```

Press **F5** in desktop VS Code to launch an Extension Development Host. On code-server, where
extension debugging is not available, install the packaged VSIX instead:

```sh
code-server --install-extension msa-viewer-0.1.0.vsix   # then reload the window
```

### Layout

```
src/extension.ts              activation, commands
src/alignmentEditorProvider.ts  read-only custom editor (file on disk, auto-reload)
src/alignmentPreview.ts       live preview of a text document
src/webviewController.ts      webview HTML/CSP, host <-> webview messages, SVG save dialog
src/formats.ts                format detection; Clustal/PHYLIP -> FASTA
webview/main.tsx              React app: toolbar + AlignmentViewer component
webview/settings.ts           settings <-> AlignmentViewer objects, nucleotide detection
esbuild.js                    builds dist/extension.js and dist/webview/
test-fixtures/                small example alignments
```

### How AlignmentViewer 2.0 is embedded

The webview bundles the ES module build of the `alignment-viewer-2` npm package
(version pinned to `2.0.0-beta-23`) with React 18:

- **Styles.** The package's precompiled `dist/standalone/alignmentviewer.css` is loaded
  as-is. Its JavaScript imports `.scss` files and reads color schemes from CSS-module
  `:export` blocks. An esbuild plugin compiles each `.scss` with Sass and turns its
  `:export` values into a JS object. Sass is pinned to 1.69.7, the version AlignmentViewer
  uses: newer Sass writes `rgb(…)` colors that AlignmentViewer's comma-splitting cannot parse.
  The build fails if that happens.
- **Workers.** AlignmentViewer creates web workers from `Function.toString()`, so the CSP
  allows `worker-src blob:`, and the bundle must not use esbuild's `keepNames`.
- **CSP.** PixiJS (the minimap) needs `'unsafe-eval'`.
- **Downloads.** AlignmentViewer downloads files by clicking an `<a download>` link, which
  does nothing in a webview. The webview intercepts those clicks and sends the data to the
  extension, which shows a save dialog.
