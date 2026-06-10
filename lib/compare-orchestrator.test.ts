import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSessionHandoff,
  getSessionJobForTab,
  handleBroadcastResult,
  nextWatchdogTransition,
  runSerializedJobs,
  settleComparison,
  waitForBroadcastResult,
} from './compare-orchestrator';
import type { CompareJob } from './broadcast';
import { createComparisonDraft, createResponderResult, transitionResult } from './compare-storage';
import { db } from './db';

describe('compare orchestrator pure behavior', () => {
  it('serializes jobs in the provided order', async () => {
    const calls: string[] = [];
    const jobs: CompareJob[] = [
      { comparisonId: 'c1', resultId: 'r1', tabId: 1, platform: 'chatgpt', role: 'responder', promptText: 'p', stateVersion: 0 },
      { comparisonId: 'c1', resultId: 'r2', tabId: 2, platform: 'claude', role: 'responder', promptText: 'p', stateVersion: 0 },
    ];

    await runSerializedJobs(jobs, async (job) => {
      calls.push(`start:${job.resultId}`);
      await Promise.resolve();
      calls.push(`finish:${job.resultId}`);
    });

    expect(calls).toEqual(['start:r1', 'finish:r1', 'start:r2', 'finish:r2']);
  });

  it('builds comparison and tab storage.session handoff keys', () => {
    const handoff = buildSessionHandoff([
      { comparisonId: 'c1', resultId: 'r1', tabId: 42, platform: 'chatgpt', role: 'responder', promptText: 'p', stateVersion: 0 },
    ]);

    expect(handoff).toEqual({
      'promptory.compare.comparison.c1': ['r1'],
      'promptory.compare.tab.42': {
        comparisonId: 'c1',
        resultId: 'r1',
        tabId: 42,
        platform: 'chatgpt',
        role: 'responder',
        promptText: 'p',
        stateVersion: 0,
      },
    });
  });

  it('expires stale streaming rows as response_timeout', () => {
    expect(nextWatchdogTransition({
      now: 100_000,
      status: 'streaming',
      updatedAt: 1,
    })).toEqual({ status: 'error', errorCode: 'response_timeout' });
  });

  describe('compare runtime core', () => {
    beforeEach(async () => {
      await db.delete();
      await db.open();
    });

    it('settles a comparison after all responder rows are terminal', async () => {
      const comparison = await createComparisonDraft({
        promptText: 'Compare storage engines',
        selectedPlatforms: ['chatgpt', 'claude'],
        synthesizerPlatform: null,
      });
      const first = await createResponderResult({
        comparisonId: comparison.id,
        platform: 'chatgpt',
        promptText: comparison.promptText,
      });
      const second = await createResponderResult({
        comparisonId: comparison.id,
        platform: 'claude',
        promptText: comparison.promptText,
      });
      await transitionResult({
        resultId: first.id,
        fromStateVersion: 0,
        changes: { status: 'done', responseText: 'A', responseCharCount: 1 },
      });
      await transitionResult({
        resultId: second.id,
        fromStateVersion: 0,
        changes: { status: 'error', errorCode: 'response_timeout' },
      });

      await expect(settleComparison(comparison.id)).resolves.toBe('partial');
      expect(await db.comparisons.get(comparison.id)).toMatchObject({
        status: 'partial',
        doneCount: 1,
        errorCount: 1,
        resultCount: 2,
      });
    });

    it('finalizes a broadcast result row and resolves the pending waiter', async () => {
      const comparison = await createComparisonDraft({
        promptText: 'Explain replication',
        selectedPlatforms: ['chatgpt'],
        synthesizerPlatform: null,
      });
      const result = await createResponderResult({
        comparisonId: comparison.id,
        platform: 'chatgpt',
        promptText: comparison.promptText,
      });
      const waiter = waitForBroadcastResult(result.id, 1000);

      await handleBroadcastResult({
        comparisonId: comparison.id,
        resultId: result.id,
        status: 'done',
        responseText: 'Replicas copy data.',
        maybeIncomplete: false,
        turnIndexAtSubmit: 3,
        errorCode: null,
        errorMessage: null,
      });

      await expect(waiter).resolves.toMatchObject({
        resultId: result.id,
        status: 'done',
      });
      expect(await db.comparisonResults.get(result.id)).toMatchObject({
        status: 'done',
        responseText: 'Replicas copy data.',
        responseCharCount: 19,
        turnIndexAtSubmit: 3,
        stateVersion: 1,
      });
    });

    it('looks up GET_JOB payloads from storage.session by tab id', async () => {
      const job: CompareJob = {
        comparisonId: 'c1',
        resultId: 'r1',
        tabId: 42,
        platform: 'chatgpt',
        role: 'responder',
        promptText: 'p',
        stateVersion: 0,
      };
      vi.mocked(chrome.storage.session.get).mockResolvedValueOnce({
        'promptory.compare.tab.42': job,
      });

      await expect(getSessionJobForTab(42)).resolves.toEqual(job);
    });
  });
});
