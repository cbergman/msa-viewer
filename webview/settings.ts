/**
 * Serializable viewer settings and their mapping to AlignmentViewer 2.0's
 * property objects (which are compared by identity, so they must be looked
 * up from the library's lists rather than recreated).
 */
import {
  Alignment,
  AlignmentTypes,
  AminoAcidColorSchemes,
  NucleotideColorSchemes,
  PositionsToStyle,
  ResidueColoring,
  SequenceSorter,
  LogoType,
  PreconfiguredPositionalBarplots,
} from 'alignment-viewer-2';

/** Mirrors ViewerConfig in src/webviewController.ts. */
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

export const AUTO_TYPE = 'auto';

export interface UiSettings extends ViewerConfig {
  alignmentType: string; // AUTO_TYPE or an AlignmentTypes key
  positionsToStyle: string;
  sortBy: string;
  logoType: string;
}

export const MIN_ZOOM = 6;
export const MAX_ZOOM = 20;

export function clampZoom(z: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z)));
}

export function settingsFromConfig(config: ViewerConfig, previous?: UiSettings): UiSettings {
  return {
    alignmentType: previous?.alignmentType ?? AUTO_TYPE,
    positionsToStyle: previous?.positionsToStyle ?? PositionsToStyle.ALL.key,
    sortBy: previous?.sortBy ?? SequenceSorter.INPUT.key,
    logoType: previous?.logoType ?? LogoType.LETTERS.key,
    ...config,
    zoomLevel: clampZoom(config.zoomLevel),
  };
}

function byKey<T extends { key: string }>(list: T[], key: string, fallback: T): T {
  return list.find((x) => x.key === key) ?? fallback;
}

export function resolve(s: UiSettings, predictedType: typeof AlignmentTypes.AMINOACID | typeof AlignmentTypes.NUCLEOTIDE) {
  const alignmentType =
    s.alignmentType === AUTO_TYPE ? predictedType : byKey(AlignmentTypes.list, s.alignmentType, predictedType);
  const sorters =
    alignmentType === AlignmentTypes.NUCLEOTIDE
      ? SequenceSorter.ALL_NUCLEOTIDE_SORTERS
      : SequenceSorter.ALL_AMINO_ACID_SORTERS;
  return {
    alignmentType,
    sorters,
    sortBy: byKey(sorters, s.sortBy, SequenceSorter.INPUT),
    aaColorScheme: byKey(AminoAcidColorSchemes.list, s.aminoAcidColorScheme, AminoAcidColorSchemes.list[0]),
    ntColorScheme: byKey(NucleotideColorSchemes.list, s.nucleotideColorScheme, NucleotideColorSchemes.list[0]),
    residueColoring: byKey(ResidueColoring.list, s.residueColoring, ResidueColoring.LIGHT),
    positionsToStyle: byKey(PositionsToStyle.list, s.positionsToStyle, PositionsToStyle.ALL),
    logoType: byKey(LogoType.list, s.logoType, LogoType.LETTERS),
    barplots: PreconfiguredPositionalBarplots.list.filter((b) => s.barplots.includes(b.key)),
  };
}

/**
 * AlignmentViewer predicts "nucleotide" only if every letter is a valid
 * nucleotide code, so a few lowercase or ambiguity characters make a DNA
 * alignment look like protein. Instead call it nucleotide when at least 90%
 * of letters (case-insensitive) are A, C, G, T, U or N. Samples up to ~2M residues.
 */
export function predictAlignmentType(alignment: Alignment) {
  let letters = 0;
  let nt = 0;
  for (const seq of alignment.getSequences()) {
    const s = seq.sequence;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i) | 0x20; // ASCII lower-case
      if (c >= 97 && c <= 122) {
        letters++;
        if (c === 97 || c === 99 || c === 103 || c === 116 || c === 117 || c === 110) {
          nt++;
        }
      }
    }
    if (letters > 2_000_000) {
      break;
    }
  }
  return letters > 0 && nt / letters >= 0.9 ? AlignmentTypes.NUCLEOTIDE : AlignmentTypes.AMINOACID;
}
