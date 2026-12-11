import './main.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Alignment,
  AlignmentLoader,
  AlignmentLoadError,
  AlignmentTypes,
  AlignmentViewer,
  AminoAcidColorSchemes,
  NucleotideColorSchemes,
  PositionsToStyle,
  ResidueColoring,
  LogoType,
  PreconfiguredPositionalBarplots,
  downloadFullViewportSVG,
  IBarplotExposedProps,
} from 'alignment-viewer-2';
import {
  AUTO_TYPE,
  MAX_ZOOM,
  MIN_ZOOM,
  UiSettings,
  ViewerConfig,
  clampZoom,
  predictAlignmentType,
  resolve,
  settingsFromConfig,
} from './settings';

//
// VS Code bridge
//
interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): PersistedState | undefined;
  setState(state: PersistedState): void;
}
declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

interface PersistedState {
  settings?: UiSettings;
  showOptions?: boolean;
}

type HostMessage =
  | { type: 'loading'; name: string }
  | { type: 'load'; name: string; text: string; sourceFormat: string; config: ViewerConfig }
  | { type: 'error'; name: string; message: string }
  | { type: 'config'; config: ViewerConfig };

// AlignmentViewer exports SVGs by clicking a temporary <a download> link,
// which does nothing inside a webview. Route those to the extension host,
// which shows a save dialog.
const nativeAnchorClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
  if (this.download && this.href.startsWith('data:')) {
    vscode.postMessage({ type: 'saveFile', filename: this.download, dataUrl: this.href });
    return;
  }
  nativeAnchorClick.call(this);
};

/** Above this many residues, ask before exporting (export runs on the UI thread). */
const LARGE_EXPORT_RESIDUES = 250_000;

const FORMAT_LABELS: Record<string, string> = {
  fasta: 'FASTA',
  stockholm: 'Stockholm',
  clustal: 'Clustal → FASTA',
  phylip: 'PHYLIP → FASTA',
  unknown: '',
};

//
// Small form helpers
//
function Select(props: {
  label: string;
  value: string;
  options: { key: string; description: string }[];
  onChange: (key: string) => void;
  title?: string;
}) {
  return (
    <label className="ctl" title={props.title}>
      <span>{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
        {props.options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.description}
          </option>
        ))}
      </select>
    </label>
  );
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="ctl check" title={props.title}>
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

//
// App
//
function App() {
  const persisted = useRef<PersistedState>(vscode.getState() ?? {});
  const [settings, setSettings] = useState<UiSettings | undefined>(persisted.current.settings);
  const [showOptions, setShowOptions] = useState<boolean>(persisted.current.showOptions ?? false);

  const [name, setName] = useState('');
  const [sourceFormat, setSourceFormat] = useState('');
  const [text, setText] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [hostError, setHostError] = useState<string | undefined>();

  const triggerShowSearch = useRef<() => void | undefined>();
  const visibleIdxs = useRef<{ seqIdxStart: number; seqIdxEnd: number } | undefined>();

  // persist UI state so it survives the webview being reloaded
  useEffect(() => {
    vscode.setState({ settings, showOptions });
  }, [settings, showOptions]);

  // messages from the extension host
  useEffect(() => {
    const onMessage = (event: MessageEvent<HostMessage>) => {
      const msg = event.data;
      switch (msg.type) {
        case 'loading':
          setName(msg.name);
          setLoading(true);
          break;
        case 'load':
          setName(msg.name);
          setSourceFormat(msg.sourceFormat);
          setHostError(undefined);
          // first load uses the user's msaViewer.* settings; later reloads keep toolbar choices
          setSettings((prev) => prev ?? settingsFromConfig(msg.config));
          setText(msg.text);
          setLoading(false);
          break;
        case 'error':
          setName(msg.name);
          setHostError(msg.message);
          setText(undefined);
          setLoading(false);
          break;
        case 'config':
          setSettings((prev) => settingsFromConfig(msg.config, prev));
          break;
      }
    };
    window.addEventListener('message', onMessage);
    vscode.postMessage({ type: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // parse (re-parsed only when the text or duplicate handling changes)
  const removeDuplicates = settings?.removeDuplicateSequences ?? false;
  const parsed = useMemo((): { alignment?: Alignment; error?: AlignmentLoadError | Error } => {
    if (text === undefined) {
      return {};
    }
    try {
      return { alignment: AlignmentLoader.loadAlignmentFromText(name || 'alignment', text, removeDuplicates) };
    } catch (e) {
      return { error: e as AlignmentLoadError | Error };
    }
  }, [text, name, removeDuplicates]);

  const update = useCallback((patch: Partial<UiSettings>) => {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const alignment = parsed.alignment;
  const predictedType = useMemo(() => (alignment ? predictAlignmentType(alignment) : undefined), [alignment]);
  const r = useMemo(
    () => (alignment && settings && predictedType ? resolve(settings, predictedType) : undefined),
    [alignment, settings, predictedType]
  );

  const logoSvgId = alignment ? `logo-${alignment.getUUID()}` : 'logo';
  const barplotProps: IBarplotExposedProps[] = useMemo(
    () =>
      !alignment || !r
        ? []
        : r.barplots.map((bp) => ({
            svgId: `${bp.key}-barplot-${alignment.getUUID()}`,
            dataSeriesSet: [bp],
          })),
    [alignment, r]
  );

  const [exporting, setExporting] = useState(false);
  const [pendingExport, setPendingExport] = useState<{ allRows: boolean; residues: number } | undefined>();

  const exportSvg = useCallback(
    (allRows: boolean, confirmed = false) => {
      if (!alignment || !r || !settings || exporting) {
        return;
      }
      const vis = visibleIdxs.current;
      const startSeqIdx = allRows || !vis ? 0 : vis.seqIdxStart;
      const endSeqIdx = allRows || !vis ? alignment.getSequenceCount() - 1 : vis.seqIdxEnd;
      // AlignmentViewer writes one SVG element per residue on the main thread
      const residues = (endSeqIdx - startSeqIdx + 1) * alignment.getSequenceLength();
      if (residues > LARGE_EXPORT_RESIDUES && !confirmed) {
        setPendingExport({ allRows, residues });
        return;
      }
      setPendingExport(undefined);
      setExporting(true);
      // let the "Exporting…" state paint before the synchronous export blocks the page
      setTimeout(() => {
        try {
          downloadFullViewportSVG({
            alignment,
            sortBy: r.sortBy,
            alignmentType: r.alignmentType,
            aaColorScheme: r.aaColorScheme,
            ntColorScheme: r.ntColorScheme,
            positionsToStyle: r.positionsToStyle,
            residueColoring: r.residueColoring,
            logoSvgId: settings.showLogo ? logoSvgId : undefined,
            barplots: barplotProps.map((bp) => ({
              svgId: bp.svgId,
              title: bp.dataSeriesSet.map((ds) => ds.description).join('/'),
            })),
            includePositionAxis: true,
            includeMetadata: true,
            startSeqIdx,
            endSeqIdx,
            svgFilename: `${name.replace(/\.[^.]+$/, '')}${allRows ? '' : '_visible'}.svg`,
          });
        } catch (e) {
          vscode.postMessage({ type: 'showError', message: `MSA Viewer: SVG export failed: ${(e as Error).message}` });
        } finally {
          setExporting(false);
        }
      }, 50);
    },
    [alignment, r, settings, exporting, logoSvgId, barplotProps, name]
  );

  // ctrl/cmd + / - zoom when the viewer has focus
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !settings) {
        return;
      }
      if (e.key === '=' || e.key === '+') {
        update({ zoomLevel: clampZoom(settings.zoomLevel + 1) });
        e.preventDefault();
      } else if (e.key === '-') {
        update({ zoomLevel: clampZoom(settings.zoomLevel - 1) });
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settings, update]);

  //
  // render
  //
  const error = hostError ?? (parsed.error ? describeError(parsed.error) : undefined);

  const summary = alignment ? (
    <span className="summary" title={name}>
      <strong>{name}</strong>
      <span>
        {alignment.getSequenceCount().toLocaleString()} seqs × {alignment.getSequenceLength().toLocaleString()} cols
      </span>
      {FORMAT_LABELS[sourceFormat] ? <span className="badge">{FORMAT_LABELS[sourceFormat]}</span> : null}
      {alignment.getNumberRemovedDuplicateSequences() > 0 ? (
        <span className="badge warn">{alignment.getNumberRemovedDuplicateSequences()} duplicates removed</span>
      ) : alignment.getNumberDuplicateSequencesInAlignment() > 0 ? (
        <span className="badge">{alignment.getNumberDuplicateSequencesInAlignment()} duplicate seqs</span>
      ) : null}
    </span>
  ) : (
    <span className="summary">
      <strong>{name}</strong>
    </span>
  );

  const isNt = r?.alignmentType === AlignmentTypes.NUCLEOTIDE;

  return (
    <div className="app">
      <div className="toolbar">
        {summary}
        {settings && r ? (
          <div className="controls">
            <Select
              label="Type"
              value={settings.alignmentType}
              options={[
                {
                  key: AUTO_TYPE,
                  description: `Auto (${predictedType === AlignmentTypes.NUCLEOTIDE ? 'nucleotide' : 'amino acid'})`,
                },
                { key: AlignmentTypes.AMINOACID.key, description: 'Amino acid' },
                { key: AlignmentTypes.NUCLEOTIDE.key, description: 'Nucleotide' },
              ]}
              onChange={(v) => update({ alignmentType: v })}
            />
            {isNt ? (
              <Select
                label="Colors"
                value={r.ntColorScheme.key}
                options={NucleotideColorSchemes.list}
                onChange={(v) => update({ nucleotideColorScheme: v })}
              />
            ) : (
              <Select
                label="Colors"
                value={r.aaColorScheme.key}
                options={AminoAcidColorSchemes.list}
                onChange={(v) => update({ aminoAcidColorScheme: v })}
              />
            )}
            <Select label="Sort" value={r.sortBy.key} options={r.sorters} onChange={(v) => update({ sortBy: v })} />
            <span className="ctl zoom" title="Zoom (Ctrl/Cmd + and -)">
              <span>Zoom</span>
              <button
                type="button"
                disabled={settings.zoomLevel <= MIN_ZOOM}
                onClick={() => update({ zoomLevel: clampZoom(settings.zoomLevel - 1) })}
              >
                −
              </button>
              <span className="zoom-value">{settings.zoomLevel}</span>
              <button
                type="button"
                disabled={settings.zoomLevel >= MAX_ZOOM}
                onClick={() => update({ zoomLevel: clampZoom(settings.zoomLevel + 1) })}
              >
                +
              </button>
            </span>
            <span className="spacer" />
            <button type="button" title="Search sequences (Ctrl/Cmd+F)" onClick={() => triggerShowSearch.current?.()}>
              Search
            </button>
            <button
              type="button"
              disabled={exporting}
              title="Export the rows currently in view as SVG"
              onClick={() => exportSvg(false)}
            >
              {exporting ? 'Exporting…' : 'Export SVG'}
            </button>
            <button
              type="button"
              disabled={exporting}
              title="Export every row as SVG (large alignments produce large files)"
              onClick={() => exportSvg(true)}
            >
              Export all rows
            </button>
            <button
              type="button"
              className={showOptions ? 'active' : ''}
              title="More display options"
              onClick={() => setShowOptions(!showOptions)}
            >
              Options
            </button>
          </div>
        ) : null}
      </div>

      {settings && r && showOptions ? (
        <div className="toolbar options">
          <Select
            label="Residues"
            value={r.residueColoring.key}
            options={ResidueColoring.list}
            onChange={(v) => update({ residueColoring: v })}
          />
          <Select
            label="Color positions"
            value={r.positionsToStyle.key}
            options={PositionsToStyle.list}
            onChange={(v) => update({ positionsToStyle: v })}
          />
          <Check label="Logo" checked={settings.showLogo} onChange={(v) => update({ showLogo: v })} />
          {settings.showLogo ? (
            <Select label="Logo style" value={r.logoType.key} options={LogoType.list} onChange={(v) => update({ logoType: v })} />
          ) : null}
          <Check label="Minimap" checked={settings.showMinimap} onChange={(v) => update({ showMinimap: v })} />
          <Check
            label="Names"
            title="Sequence names / annotations column"
            checked={settings.showAnnotations}
            onChange={(v) => update({ showAnnotations: v })}
          />
          <span className="ctl group">
            <span>Plots</span>
            {PreconfiguredPositionalBarplots.list.map((bp) => (
              <Check
                key={bp.key}
                label={bp.description}
                checked={settings.barplots.includes(bp.key)}
                onChange={(v) =>
                  update({
                    barplots: v
                      ? [...settings.barplots, bp.key]
                      : settings.barplots.filter((k) => k !== bp.key),
                  })
                }
              />
            ))}
          </span>
          <Check
            label="Remove duplicate sequences"
            checked={settings.removeDuplicateSequences}
            onChange={(v) => update({ removeDuplicateSequences: v })}
          />
        </div>
      ) : null}

      {pendingExport ? (
        <div className="toolbar banner">
          <span>
            Exporting {pendingExport.allRows ? 'all rows' : 'the visible rows'} writes{' '}
            {pendingExport.residues.toLocaleString()} residues to SVG. This can take several minutes and produce a very
            large file, and the viewer is unresponsive until it finishes.
          </span>
          <button type="button" onClick={() => exportSvg(pendingExport.allRows, true)}>
            Export anyway
          </button>
          <button type="button" onClick={() => setPendingExport(undefined)}>
            Cancel
          </button>
        </div>
      ) : null}

      <div className="viewer-host">
        {error ? (
          <div className="message error">
            <h3>Could not display {name || 'alignment'}</h3>
            <pre>{error}</pre>
            <p>
              Supported: aligned FASTA / A2M, Stockholm, Clustal and PHYLIP. All sequences must have the same
              length (unaligned FASTA cannot be shown).
            </p>
          </div>
        ) : loading ? (
          <div className="message">Loading {name}…</div>
        ) : alignment && r && settings ? (
          <AlignmentViewer
            alignment={alignment}
            alignmentType={r.alignmentType}
            aaColorScheme={r.aaColorScheme}
            ntColorScheme={r.ntColorScheme}
            residueColoring={r.residueColoring}
            positionsToStyle={r.positionsToStyle}
            sortBy={r.sortBy}
            zoomLevel={settings.zoomLevel}
            triggerShowSearch={triggerShowSearch}
            mainViewportVisibleChanged={(idxs) => {
              visibleIdxs.current = idxs;
            }}
            disableSearch={false}
            disableSearchKeyboardShortcut={false}
            showQuery={true}
            showConsensus={true}
            showMinimap={settings.showMinimap}
            showAnnotations={settings.showAnnotations}
            showLogo={settings.showLogo}
            logoOptions={{ svgId: logoSvgId, logoType: r.logoType }}
            barplots={barplotProps}
          />
        ) : null}
      </div>
    </div>
  );
}

function describeError(e: AlignmentLoadError | Error): string {
  const details = (e as AlignmentLoadError).errors;
  if (Array.isArray(details) && details.length > 0) {
    return [e.message, ...details.map((d) => `• ${d.name}: ${d.message}`)].join('\n');
  }
  return e.message;
}

createRoot(document.getElementById('root')!).render(<App />);
