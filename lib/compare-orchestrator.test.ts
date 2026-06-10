import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildSessionHandoff,
  decideRetryResult,
  decideSynthesis,
  getSessionJobForTab,
  handleBroadcastResult,
  isAnyComparisonActive,
  nextWatchdogTransition,
  runSerializedJobs,
  settleComparison,
  waitForBroadcastResult,
} from './compare-orchestrator';
import type { CompareJob } from './broadcast';
import { createComparisonDraft, createResponderResult, transitionResult } from './compare-storage';
import { db } from './db';
import type { Comparison, ComparisonResult } from './types';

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

  it('detects an active comparison from session handoff keys', async () => {
    vi.mocked(chrome.storage.session.get).mockResolvedValueOnce({
      'promptory.compare.comparison.c1': ['r1'],
      'promptory.compare.tab.5': {},
    });
    await expect(isAnyComparisonActive()).resolves.toBe(true);
  });

  it('reports no active comparison when no handoff keys exist', async () => {
    vi.mocked(chrome.storage.session.get).mockResolvedValueOnce({
      'some.other.key': 1,
    });
    await expect(isAnyComparisonActive()).resolves.toBe(false);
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

  describe('synthesizer decision', () => {
    const comparison: Comparison = {
      id: 'c1',
      promptText: 'Question',
      promptCharCount: 8,
      selectedPlatforms: ['chatgpt', 'claude'],
      synthesizerPlatform: 'chatgpt',
      synthesizerSourceIds: [],
      status: 'running',
      stoppedReason: null,
      windowId: 1,
      tabGroupId: null,
      runMode: 'manual-v1',
      consentAcceptedAt: 1,
      resultCount: 0,
      doneCount: 0,
      errorCount: 0,
      createdAt: 1,
      startedAt: 1,
      finishedAt: null,
      updatedAt: 1,
    };

    function responder(id: string, responseText: string, status: ComparisonResult['status'] = 'done'): ComparisonResult {
      return {
        id,
        comparisonId: 'c1',
        platform: id === 'r1' ? 'chatgpt' : 'claude',
        role: 'responder',
        status,
        tabId: null,
        turnIndexAtSubmit: null,
        modelLabel: null,
        promptText: 'Question',
        responseText,
        responseCharCount: responseText.length,
        maybeIncomplete: false,
        sourceResultIds: [],
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
        stateVersion: 0,
        openedAt: null,
        typedAt: null,
        submittedAt: null,
        firstTokenAt: null,
        finishedAt: null,
        startedAt: null,
        updatedAt: 1,
      };
    }

    it('skips when no synthesizer platform is selected', () => {
      expect(decideSynthesis({
        ...comparison,
        synthesizerPlatform: null,
      }, [responder('r1', 'A'), responder('r2', 'B')])).toEqual({
        run: false,
        reason: 'no-synthesizer',
      });
    });

    it('skips when fewer than two responder answers are usable', () => {
      expect(decideSynthesis(comparison, [
        responder('r1', 'A'),
        responder('r2', '', 'error'),
      ])).toEqual({
        run: false,
        reason: 'too-few-usable',
      });
    });

    it('runs with usable responder sources', () => {
      const first = responder('r1', 'A');
      const second = responder('r2', 'B');
      expect(decideSynthesis(comparison, [first, second])).toEqual({
        run: true,
        platform: 'chatgpt',
        sources: [first, second],
      });
    });
  });

  describe('retry decision', () => {
    function row(status: ComparisonResult['status'], role: ComparisonResult['role'] = 'responder'): ComparisonResult {
      return {
        id: 'r1',
        comparisonId: 'c1',
        platform: 'chatgpt',
        role,
        status,
        tabId: null,
        turnIndexAtSubmit: null,
        modelLabel: null,
        promptText: 'Question',
        responseText: '',
        responseCharCount: 0,
        maybeIncomplete: false,
        sourceResultIds: [],
        errorCode: status === 'error' ? 'response_timeout' : null,
        errorMessage: null,
        retryCount: 0,
        stateVersion: 0,
        openedAt: null,
        typedAt: null,
        submittedAt: null,
        firstTokenAt: null,
        finishedAt: null,
        startedAt: null,
        updatedAt: 1,
      };
    }

    it('allows retry only for terminal retryable result rows', () => {
      expect(decideRetryResult(row('error'))).toEqual({ retry: true });
      expect(decideRetryResult(row('stopped'))).toEqual({ retry: true });
      expect(decideRetryResult(row('streaming'))).toEqual({
        retry: false,
        reason: 'not-terminal',
      });
      expect(decideRetryResult(row('done'))).toEqual({
        retry: false,
        reason: 'not-retryable',
      });
    });
  });
});
