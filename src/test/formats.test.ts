import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { clustalToFasta, detectFormat, phylipToFasta, prepareAlignment } from '../formats';

// compiled to out/test/, fixtures live at the repository root
const FIXTURES = path.join(__dirname, '..', '..', 'test-fixtures');
const read = (f: string) => fs.readFileSync(path.join(FIXTURES, f), 'utf8');

/** Parse FASTA into [name, sequence] pairs. */
function parseFasta(text: string): Array<[string, string]> {
  return text
    .split('>')
    .slice(1)
    .map((rec) => {
      const [header, ...seq] = rec.split('\n');
      return [header.trim(), seq.join('').trim()] as [string, string];
    });
}

suite('detectFormat', () => {
  test('recognizes each fixture', () => {
    assert.strictEqual(detectFormat(read('protein.fasta')), 'fasta');
    assert.strictEqual(detectFormat(read('example.sto')), 'stockholm');
    assert.strictEqual(detectFormat(read('example.aln')), 'clustal');
    assert.strictEqual(detectFormat(read('interleaved.phy')), 'phylip');
    assert.strictEqual(detectFormat(read('sequential_strict.phy')), 'phylip');
  });

  test('skips leading blank lines and recognizes aligner headers', () => {
    assert.strictEqual(detectFormat('\n\n>x\nAC\n'), 'fasta');
    assert.strictEqual(detectFormat('MUSCLE (3.8) multiple sequence alignment\n'), 'clustal');
    assert.strictEqual(detectFormat('hello world'), 'unknown');
  });
});

suite('clustalToFasta', () => {
  test('joins blocks and ignores conservation lines and counts', () => {
    const recs = parseFasta(clustalToFasta(read('example.aln')));
    assert.deepStrictEqual(
      recs.map((r) => r[0]),
      ['Dmel', 'Dyak', 'Dana']
    );
    assert.strictEqual(recs[0][1], 'ATGACTAACACGGATCTGAAAGCCTTGGAACTTATGTTCCAGCGACCCCT');
    recs.forEach((r) => assert.strictEqual(r[1].length, 50));
  });

  test('rejects files without a header', () => {
    assert.throws(() => clustalToFasta('Dmel ACGT\n'), /CLUSTAL/);
  });
});

suite('phylipToFasta', () => {
  test('interleaved with relaxed names and spaced blocks', () => {
    const recs = parseFasta(phylipToFasta(read('interleaved.phy')));
    assert.deepStrictEqual(
      recs.map((r) => r[0]),
      ['Dmel', 'Dyak', 'Dana']
    );
    assert.strictEqual(recs[2][1], 'ATGACTAATACGGATTTAAAGGTCCTGGAGCTATTGTTCCAGCGTCCCCT');
  });

  test('sequential with strict 10-character names containing spaces and wrapped sequence', () => {
    const recs = parseFasta(phylipToFasta(read('sequential_strict.phy')));
    assert.deepStrictEqual(recs, [
      ['Seq one', 'ACDEFGHIKLMNPQRSTVWY'],
      ['Seq two', 'ACDEFGHIKLMNPQRSTVWY'],
      ['Seq three', 'ACDEFG--KLMNPQRSTVWY'],
    ]);
  });

  test('sequential with relaxed names', () => {
    const recs = parseFasta(phylipToFasta('2 4\nlong_taxon_name_1 AC-T\nb ACGT\n'));
    assert.deepStrictEqual(recs, [
      ['long_taxon_name_1', 'AC-T'],
      ['b', 'ACGT'],
    ]);
  });

  test('reports a mismatch between header and data', () => {
    assert.throws(() => phylipToFasta('2 10\na ACGT\nb ACGT\n'), /expected 2 sequences of length 10/);
  });
});

suite('prepareAlignment', () => {
  test('normalizes CRLF line endings and a BOM', () => {
    const p = prepareAlignment('﻿' + read('crlf.fasta'));
    assert.strictEqual(p.sourceFormat, 'fasta');
    assert.ok(!p.text.includes('\r'));
    assert.ok(p.text.startsWith('>a'));
  });

  test('passes FASTA and Stockholm through unchanged', () => {
    const sto = read('example.sto');
    assert.strictEqual(prepareAlignment(sto).text, sto);
  });

  test('converts Clustal and PHYLIP to FASTA', () => {
    assert.ok(prepareAlignment(read('example.aln')).text.startsWith('>Dmel\n'));
    assert.ok(prepareAlignment(read('interleaved.phy')).text.startsWith('>Dmel\n'));
  });
});
