/** The spelling helpers in isolation. The database lookup is covered in chat.test.ts. */
import { describe, expect, it } from 'vitest';
import { applyCorrections, editDistance, pickCorrection, wordsToCheck } from '../src/answer/spelling.js';

describe('spelling helpers', () => {
  it('checks words of 4 to 40 letters, once each', () => {
    expect(wordsToCheck('what is th deploment flow ? Flow, again: the FLOW')).toEqual(['what', 'deploment', 'flow', 'again']);
    expect(wordsToCheck('a 2023 v2 ok')).toEqual([]);
  });

  it('counts insertions, deletions, substitutions and swaps', () => {
    expect(editDistance('deploment', 'deployment')).toBe(1);
    expect(editDistance('recieve', 'receive')).toBe(1);
    expect(editDistance('policy', 'police')).toBe(1);
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('same', 'same')).toBe(0);
  });

  it('picks the closest known word, and nothing that is too far', () => {
    expect(
      pickCorrection('deploment', [
        { term: 'deployments', similarity: 0.5 },
        { term: 'deployment', similarity: 0.62 },
        { term: 'department', similarity: 0.33 },
      ]),
    ).toBe('deployment');
    // Short words allow one edit only.
    expect(pickCorrection('flwo', [{ term: 'flow', similarity: 0.3 }])).toBe('flow');
    expect(pickCorrection('cats', [{ term: 'cuts', similarity: 0.3 }, { term: 'coats', similarity: 0.35 }])).toBe('coats');
    expect(pickCorrection('refund', [{ term: 'return', similarity: 0.33 }])).toBeNull();
    expect(pickCorrection('france', [{ term: 'finance', similarity: 0.29 }])).toBeNull();
    expect(pickCorrection('word', [])).toBeNull();
  });

  it('replaces whole words only, keeping a leading capital', () => {
    expect(applyCorrections('what is th deploment flow ?', [{ from: 'deploment', to: 'deployment' }])).toBe(
      'what is th deployment flow ?',
    );
    expect(applyCorrections('Deploment steps; predeploment', [{ from: 'deploment', to: 'deployment' }])).toBe(
      'Deployment steps; predeploment',
    );
  });
});
