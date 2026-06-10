import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import {
  createComparisonDraft,
  createResponderResult,
  createSynthesizerResult,
  transitionResult,
} from './compare-storage';

describe('compare storage helpers', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
  });

  it('creates comparison and responder rows in Dexie v6 tables', async () => {
    const comparison = await createComparisonDraft({
      promptText: 'Compare battery chemistries',
      selectedPlatforms: ['chatgpt', 'claude'],
      synthesizerPlatform: 'chatgpt',
    });

    const result = await createResponderResult({
      comparisonId: comparison.id,
      platform: 'claude',
      promptText: comparison.promptText,
    });

    expect(await db.comparisons.get(comparison.id)).toMatchObject({
      status: 'draft',
      promptCharCount: 27,
      resultCount: 0,
    });
    expect(await db.comparisonResults.get(result.id)).toMatchObject({
      comparisonId: comparison.id,
      role: 'responder',
      status: 'queued',
      stateVersion: 0,
    });
  });

  it('rejects stale result transitions with stateVersion guard', async () => {
    const comparison = await createComparisonDraft({
      promptText: 'Explain IndexedDB',
      selectedPlatforms: ['chatgpt'],
      synthesizerPlatform: null,
    });
    const result = await createResponderResult({
      comparisonId: comparison.id,
      platform: 'chatgpt',
      promptText: comparison.promptText,
    });

    const accepted = await transitionResult({
      resultId: result.id,
      fromStateVersion: 0,
      changes: { status: 'typing', tabId: 101, typedAt: 10 },
    });
    const rejected = await transitionResult({
      resultId: result.id,
      fromStateVersion: 0,
      changes: { status: 'queued' },
    });

    expect(accepted).toBe(true);
    expect(rejected).toBe(false);
    expect(await db.comparisonResults.get(result.id)).toMatchObject({
      status: 'typing',
      stateVersion: 1,
    });
  });

  it('creates synthesizer rows with source attribution', async () => {
    const comparison = await createComparisonDraft({
      promptText: 'Compare database choices',
      selectedPlatforms: ['chatgpt', 'claude'],
      synthesizerPlatform: 'chatgpt',
    });

    const result = await createSynthesizerResult({
      comparisonId: comparison.id,
      platform: 'chatgpt',
      promptText: 'Meta prompt',
      sourceResultIds: ['r1', 'r2'],
    });

    expect(await db.comparisonResults.get(result.id)).toMatchObject({
      comparisonId: comparison.id,
      platform: 'chatgpt',
      role: 'synthesizer',
      promptText: 'Meta prompt',
      sourceResultIds: ['r1', 'r2'],
      status: 'queued',
      stateVersion: 0,
    });
  });
});
