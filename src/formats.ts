/**
 * Alignment format detection and conversion.
 *
 * AlignmentViewer 2.0 parses FASTA/A2M and Stockholm natively. Clustal and
 * PHYLIP are converted to aligned FASTA here, in the extension host, before
 * the text is handed to the webview.
 *
 * Everything in this module is pure (no vscode API) so it can be unit tested.
 */

export type AlignmentFormat = 'fasta' | 'stockholm' | 'clustal' | 'phylip' | 'unknown';

export interface PreparedAlignment {
  /** Text in a format AlignmentViewer 2.0 can parse (FASTA or Stockholm). */
  text: string;
  /** The format detected in the original file. */
  sourceFormat: AlignmentFormat;
}

const CLUSTAL_HEADER = /^(CLUSTAL|MUSCLE|PROBCONS|MSAPROBS|T-COFFEE|KALIGN|MAFFT)\b/i;

function firstNonEmptyLine(text: string): string {
  for (const line of text.split('\n')) {
    if (line.trim().length > 0) {
      return line;
    }
  }
  return '';
}

export function detectFormat(text: string): AlignmentFormat {
  const first = firstNonEmptyLine(text).trim();
  if (first.startsWith('>')) {
    return 'fasta';
  }
  if (/^#\s*STOCKHOLM/i.test(first)) {
    return 'stockholm';
  }
  if (CLUSTAL_HEADER.test(first)) {
    return 'clustal';
  }
  if (/^\d+\s+\d+(\s|$)/.test(first)) {
    return 'phylip';
  }
  return 'unknown';
}

function toFasta(names: string[], seqs: string[]): string {
  const out: string[] = [];
  for (let i = 0; i < names.length; i++) {
    out.push(`>${names[i]}`, seqs[i]);
  }
  return out.join('\n') + '\n';
}

/**
 * Parse Clustal (.aln) output, including the variants written by MUSCLE,
 * T-Coffee, MAFFT and others. Conservation lines (which begin with
 * whitespace) and trailing residue counts are ignored.
 */
export function clustalToFasta(text: string): string {
  const lines = text.split('\n');
  const order: string[] = [];
  const seqs = new Map<string, string[]>();
  let headerSeen = false;

  for (const line of lines) {
    if (!headerSeen) {
      if (line.trim().length === 0) {
        continue;
      }
      if (!CLUSTAL_HEADER.test(line.trim())) {
        throw new Error('Clustal file must begin with a CLUSTAL (or MUSCLE, T-COFFEE, ...) header line');
      }
      headerSeen = true;
      continue;
    }
    // blank lines separate blocks; lines starting with whitespace are
    // conservation annotations
    if (line.trim().length === 0 || /^\s/.test(line)) {
      continue;
    }
    const fields = line.trim().split(/\s+/);
    if (fields.length < 2) {
      continue;
    }
    const name = fields[0];
    const seq = fields[1];
    if (!seqs.has(name)) {
      seqs.set(name, []);
      order.push(name);
    }
    seqs.get(name)!.push(seq);
  }

  if (order.length === 0) {
    throw new Error('No sequences found in Clustal file');
  }
  return toFasta(order, order.map((n) => seqs.get(n)!.join('')));
}

interface PhylipHeader {
  ntax: number;
  nchar: number;
  body: string[];
}

function readPhylipHeader(text: string): PhylipHeader {
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim().length === 0) {
    i++;
  }
  const m = /^\s*(\d+)\s+(\d+)/.exec(lines[i] ?? '');
  if (!m) {
    throw new Error('PHYLIP file must begin with "<number of taxa> <number of characters>"');
  }
  return { ntax: parseInt(m[1], 10), nchar: parseInt(m[2], 10), body: lines.slice(i + 1) };
}

type NameSplitter = (line: string) => [string, string];

const relaxedSplit: NameSplitter = (line) => {
  const t = line.trim();
  const m = /^(\S+)\s*(.*)$/.exec(t)!;
  return [m[1], m[2].replace(/\s+/g, '')];
};

const strictSplit: NameSplitter = (line) => {
  return [line.slice(0, 10).trim(), line.slice(10).replace(/\s+/g, '')];
};

/** Sequential: each record is a name line followed by continuation lines until nchar is reached. */
function parsePhylipSequential(h: PhylipHeader, split: NameSplitter): [string[], string[]] | undefined {
  const lines = h.body.filter((l) => l.trim().length > 0);
  const names: string[] = [];
  const seqs: string[] = [];
  let i = 0;
  for (let t = 0; t < h.ntax; t++) {
    if (i >= lines.length) {
      return undefined;
    }
    let [name, seq] = split(lines[i++]);
    while (seq.length < h.nchar && i < lines.length) {
      seq += lines[i++].replace(/\s+/g, '');
    }
    if (seq.length !== h.nchar) {
      return undefined;
    }
    names.push(name);
    seqs.push(seq);
  }
  return i === lines.length ? [names, seqs] : undefined;
}

/** Interleaved: first block has names, following blocks are sequence only, ntax lines each. */
function parsePhylipInterleaved(h: PhylipHeader, split: NameSplitter): [string[], string[]] | undefined {
  const lines = h.body.filter((l) => l.trim().length > 0);
  if (lines.length < h.ntax || lines.length % h.ntax !== 0) {
    return undefined;
  }
  const names: string[] = [];
  const seqs: string[] = [];
  for (let t = 0; t < h.ntax; t++) {
    const [name, seq] = split(lines[t]);
    names.push(name);
    seqs.push(seq);
  }
  for (let i = h.ntax; i < lines.length; i++) {
    seqs[i % h.ntax] += lines[i].replace(/\s+/g, '');
  }
  return seqs.every((s) => s.length === h.nchar) ? [names, seqs] : undefined;
}

/**
 * Parse PHYLIP in sequential or interleaved layout, with relaxed
 * (whitespace-delimited, any length) or strict (10-character) names.
 */
export function phylipToFasta(text: string): string {
  const h = readPhylipHeader(text);
  const attempts: Array<() => [string[], string[]] | undefined> = [
    () => parsePhylipSequential(h, relaxedSplit),
    () => parsePhylipInterleaved(h, relaxedSplit),
    () => parsePhylipSequential(h, strictSplit),
    () => parsePhylipInterleaved(h, strictSplit),
  ];
  for (const attempt of attempts) {
    const r = attempt();
    if (r) {
      return toFasta(r[0], r[1]);
    }
  }
  throw new Error(
    `Could not parse PHYLIP file: expected ${h.ntax} sequences of length ${h.nchar} ` +
      '(tried sequential and interleaved layouts with relaxed and strict names)'
  );
}

/**
 * Normalize line endings and convert to a format AlignmentViewer 2.0 reads.
 * @throws Error with a user-readable message if conversion fails.
 */
export function prepareAlignment(rawText: string): PreparedAlignment {
  // strip a UTF-8 BOM and normalize Windows / old Mac line endings
  const text = rawText.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const sourceFormat = detectFormat(text);
  switch (sourceFormat) {
    case 'clustal':
      return { text: clustalToFasta(text), sourceFormat };
    case 'phylip':
      return { text: phylipToFasta(text), sourceFormat };
    default:
      // fasta, stockholm, or unknown (AlignmentViewer reports its own parse errors)
      return { text, sourceFormat };
  }
}
