import { isTerminalComparisonResultStatus, type CompareJob, type CompareResultReport } from './broadcast';
import { db } from './db';
import { allConfigs, isComparePlatformConfigured } from './platforms-config';
import {
  aggregateComparisonStatus,
  createResponderResult,
  createSynthesizerResult,
  isNonTerminalResultStatus,
  isUsableResponderResult,
  listNonTerminalComparisons,
  markComparisonStarted,
  transitionResult,
} from './compare-storage';
import { getSettings } from './storage';
import { buildSynthesizerPrompt } from './synthesizer';
import type {
  CompareErrorCode,
  Comparison,
  ComparisonResult,
  ComparisonResultStatus,
} from './types';

export const COMPARE_WATCHDOG_ALARM_NAME = 'promptory-compare-watchdog';
const pendingResults = new Map<string, (report: CompareResultReport) => void>();

export const COMPARE_WATCHDOG_DEADLINES_MS: Record<string, number> = {
  queued: 30_000,
  opening: 45_000,
  typing: 30_000,
  submitted: 45_000,
  streaming: 90_000,
  'needs-login': 0,
};

export async function runSerializedJobs(
  jobs: CompareJob[],
  driveJob: (job: CompareJob) => Promise<void>,
): Promise<void> {
  for (const job of jobs) {
    await driveJob(job);
  }
}

export function buildSessionHandoff(jobs: CompareJob[]): Record<string, unknown> {
  const handoff: Record<string, unknown> = {};
  for (const job of jobs) {
    const comparisonKey = `promptory.compare.comparison.${job.comparisonId}`;
    const existing = (handoff[comparisonKey] as string[] | undefined) ?? [];
    handoff[comparisonKey] = [...existing, job.resultId];
    handoff[`promptory.compare.tab.${job.tabId}`] = job;
  }
  return handoff;
}

export function nextWatchdogTransition(input: {
  now: number;
  status: ComparisonResultStatus;
  updatedAt: number;
}): { status: 'error'; errorCode: CompareErrorCode } | null {
  if (['done', 'partial', 'error', 'stopped', 'needs-login'].includes(input.status)) {
    return null;
  }
  const deadline = COMPARE_WATCHDOG_DEADLINES_MS[input.status] ?? 30_000;
  if (input.now - input.updatedAt <= deadline) return null;
  return {
    status: 'error',
    errorCode: input.status === 'streaming' ? 'response_timeout' : 'extension_context_invalidated',
  };
}

let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

// MV3 service workers are evicted after ~30s idle. A serialized compare run
// spends long stretches awaiting a tab's streamed answer with no inbound
// events, so the worker can die mid-run — losing the in-memory serialized loop
// and pending-result waiters (this is what produced the "Extension restarted"
// failures). A periodic chrome API call resets the idle timer for the duration.
function startCompareKeepAlive(): void {
  if (keepAliveTimer !== null) return;
  keepAliveTimer = setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo(() => {});
    } catch {
      /* worker tearing down — nothing to do */
    }
  }, 20_000);
}

function stopCompareKeepAlive(): void {
  if (keepAliveTimer === null) return;
  clearInterval(keepAliveTimer);
  keepAliveTimer = null;
}

/** True when any comparison still has live session handoff state. */
export async function isAnyComparisonActive(): Promise<boolean> {
  const all = await chrome.storage.session.get(null);
  return Object.keys(all).some((key) =>
    key.startsWith('promptory.compare.comparison.'),
  );
}

export async function startComparison(comparisonId: string): Promise<void> {
  const comparison = await db.comparisons.get(comparisonId);
  if (!comparison) throw new Error(`Comparison not found: ${comparisonId}`);

  const createdWindow = await chrome.windows.create({
    url: 'about:blank',
    focused: true,
  });
  if (createdWindow?.id === undefined) throw new Error('tab_create_failed');
  const windowId = createdWindow.id;
  startCompareKeepAlive();

  const jobs: CompareJob[] = [];
  for (const platform of comparison.selectedPlatforms) {
    const config = allConfigs.find((candidate) => candidate.id === platform);
    if (!config || !isComparePlatformConfigured(config)) {
      const result = await createResponderResult({
        comparisonId,
        platform,
        promptText: comparison.promptText,
      });
      await transitionResult({
        resultId: result.id,
        fromStateVersion: 0,
        changes: {
          status: 'error',
          errorCode: 'platform_not_configured',
          errorMessage: 'Compare selectors have not been verified for this platform.',
          finishedAt: Date.now(),
        },
      });
      continue;
    }

    const tab = await chrome.tabs.create({
      windowId,
      url: config.newChatUrl,
      active: false,
    });
    if (tab.id === undefined) throw new Error('tab_create_failed');
    const result = await createResponderResult({
      comparisonId,
      platform,
      promptText: comparison.promptText,
    });
    jobs.push({
      comparisonId,
      resultId: result.id,
      tabId: tab.id,
      platform,
      role: 'responder',
      promptText: comparison.promptText,
      stateVersion: 0,
    });
  }

  const tabGroupId = await groupTabsIfAvailable(jobs.map((job) => job.tabId));
  await markComparisonStarted(comparisonId, {
    windowId,
    tabGroupId,
  });
  await chrome.storage.session.set(buildSessionHandoff(jobs));
  await runSerializedJobs(jobs, driveCompareJob);
  await settleComparison(comparisonId);
  await maybeRunSynthesizer(comparisonId);
  await settleComparison(comparisonId);
  stopCompareKeepAlive();
}

export function decideRetryResult(
  result: ComparisonResult,
): { retry: true } | { retry: false; reason: 'not-terminal' | 'not-retryable' } {
  if (!isTerminalComparisonResultStatus(result.status)) {
    return { retry: false, reason: 'not-terminal' };
  }
  if (result.status === 'done') {
    return { retry: false, reason: 'not-retryable' };
  }
  return { retry: true };
}

export async function retryResult(resultId: string): Promise<void> {
  const result = await db.comparisonResults.get(resultId);
  if (!result) throw new Error(`Result not found: ${resultId}`);
  const decision = decideRetryResult(result);
  if (!decision.retry) throw new Error(decision.reason);
  const comparison = await db.comparisons.get(result.comparisonId);
  if (!comparison) throw new Error(`Comparison not found: ${result.comparisonId}`);
  const config = allConfigs.find((candidate) => candidate.id === result.platform);
  if (!config || !isComparePlatformConfigured(config)) {
    await transitionResult({
      resultId,
      fromStateVersion: result.stateVersion,
      changes: {
        status: 'error',
        errorCode: 'platform_not_configured',
        errorMessage: 'Compare selectors have not been verified for this platform.',
        retryCount: result.retryCount + 1,
        finishedAt: Date.now(),
      },
    });
    await notifyComparisonUpdated(result.comparisonId);
    return;
  }
  const tab = await chrome.tabs.create({
    windowId: comparison.windowId ?? undefined,
    url: config.newChatUrl,
    active: false,
  });
  if (tab.id === undefined) throw new Error('tab_create_failed');
  if (comparison.tabGroupId !== null && chrome.tabs.group) {
    await chrome.tabs.group({
      tabIds: [tab.id],
      groupId: comparison.tabGroupId,
    }).catch(() => {});
  }
  await transitionResult({
    resultId,
    fromStateVersion: result.stateVersion,
    changes: {
      status: 'queued',
      tabId: tab.id,
      responseText: '',
      responseCharCount: 0,
      maybeIncomplete: false,
      errorCode: null,
      errorMessage: null,
      retryCount: result.retryCount + 1,
      openedAt: null,
      typedAt: null,
      submittedAt: null,
      firstTokenAt: null,
      finishedAt: null,
    },
  });
  const job: CompareJob = {
    comparisonId: result.comparisonId,
    resultId,
    tabId: tab.id,
    platform: result.platform,
    role: result.role,
    promptText: result.promptText,
    stateVersion: result.stateVersion + 1,
  };
  await chrome.storage.session.set(buildSessionHandoff([job]));
  await notifyComparisonUpdated(result.comparisonId);
  await driveCompareJob(job);
  await settleComparison(result.comparisonId);
}

async function groupTabsIfAvailable(tabIds: number[]): Promise<number | null> {
  const nonEmptyTabIds = toNonEmptyTabIds(tabIds);
  if (!chrome.tabs.group || !nonEmptyTabIds) return null;
  try {
    const groupId = await chrome.tabs.group({ tabIds: nonEmptyTabIds });
    return typeof groupId === 'number' ? groupId : null;
  } catch {
    return null;
  }
}

function toNonEmptyTabIds(tabIds: number[]): [number, ...number[]] | null {
  const [first, ...rest] = tabIds;
  if (first === undefined) return null;
  return [first, ...rest];
}

async function driveCompareJob(job: CompareJob): Promise<void> {
  await chrome.tabs.update(job.tabId, { active: true });
  await transitionResult({
    resultId: job.resultId,
    fromStateVersion: job.stateVersion,
    changes: { status: 'opening', tabId: job.tabId, openedAt: Date.now() },
  });
  await sendRunJobWithRetry(job);
  try {
    await waitForBroadcastResult(job.resultId, getJobTimeoutMs(job));
  } catch {
    const current = await db.comparisonResults.get(job.resultId);
    if (!current || !isNonTerminalResultStatus(current.status)) return;
    await transitionResult({
      resultId: job.resultId,
      fromStateVersion: current.stateVersion,
      changes: {
        status: 'error',
        errorCode: 'response_timeout',
        errorMessage: 'Timed out waiting for compare result.',
        finishedAt: Date.now(),
      },
    });
    await notifyComparisonUpdated(job.comparisonId);
  }
}

async function sendRunJobWithRetry(job: CompareJob): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await chrome.tabs.sendMessage(job.tabId, {
        type: 'RUN_JOB',
        payload: { job },
      });
      return;
    } catch (err) {
      if (attempt === 2) return;
      await sleep(1_000);
    }
  }
}

function getJobTimeoutMs(job: CompareJob): number {
  const config = allConfigs.find((candidate) => candidate.id === job.platform);
  return (config?.doneHeuristic.maxWaitMs ?? 90_000) + 30_000;
}

export async function stopComparison(comparisonId: string): Promise<void> {
  const results = await db.comparisonResults
    .where('comparisonId')
    .equals(comparisonId)
    .toArray();
  await db.transaction('rw', db.comparisons, db.comparisonResults, async () => {
    await db.comparisons.update(comparisonId, {
      status: 'stopped',
      stoppedReason: 'user',
      finishedAt: Date.now(),
      updatedAt: Date.now(),
    });
    for (const result of results) {
      if (['done', 'partial', 'error', 'stopped'].includes(result.status)) continue;
      await db.comparisonResults.update(result.id, {
        status: 'stopped',
        errorCode: 'orchestrator_stopped',
        finishedAt: Date.now(),
        updatedAt: Date.now(),
        stateVersion: result.stateVersion + 1,
      });
    }
  });
  await chrome.storage.session.remove([
    `promptory.compare.comparison.${comparisonId}`,
    ...results
      .filter((result) => result.tabId !== null)
      .map((result) => `promptory.compare.tab.${result.tabId}`),
  ]);
}

export async function runCompareWatchdog(): Promise<void> {
  const comparisons = await listNonTerminalComparisons();
  const now = Date.now();
  for (const comparison of comparisons) {
    const results = await db.comparisonResults
      .where('comparisonId')
      .equals(comparison.id)
      .toArray();
    for (const result of results) {
      const transition = nextWatchdogTransition({
        now,
        status: result.status,
        updatedAt: result.updatedAt,
      });
      if (!transition) continue;
      await transitionResult({
        resultId: result.id,
        fromStateVersion: result.stateVersion,
        changes: {
          status: transition.status,
          errorCode: transition.errorCode,
          finishedAt: now,
        },
      });
    }
  }
  // Backstop cleanup: if a run threw or the worker restarted, stop the keepalive
  // once nothing is left running.
  const stillRunning = await listNonTerminalComparisons();
  if (stillRunning.length === 0) stopCompareKeepAlive();
}

export async function getSessionJobForTab(tabId: number | undefined): Promise<CompareJob | null> {
  if (tabId === undefined) return null;
  const key = `promptory.compare.tab.${tabId}`;
  const values = await chrome.storage.session.get(key);
  return (values[key] as CompareJob | undefined) ?? null;
}

export function waitForBroadcastResult(
  resultId: string,
  timeoutMs: number,
): Promise<CompareResultReport> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingResults.delete(resultId);
      reject(new Error('response_timeout'));
    }, timeoutMs);
    pendingResults.set(resultId, (report) => {
      clearTimeout(timeout);
      resolve(report);
    });
  });
}

export async function handleJobStatus(payload: {
  resultId: string;
  status: ComparisonResultStatus;
  stateVersion: number;
}): Promise<void> {
  const current = await db.comparisonResults.get(payload.resultId);
  if (!current) return;
  const now = Date.now();
  const changes: Parameters<typeof transitionResult>[0]['changes'] = {
    status: payload.status,
  };
  if (payload.status === 'typing') changes.typedAt = now;
  if (payload.status === 'submitted') changes.submittedAt = now;
  if (payload.status === 'streaming') changes.firstTokenAt = now;
  if (payload.status === 'needs-login') {
    changes.errorCode = 'login_required';
    changes.finishedAt = now;
  }
  await transitionResult({
    resultId: payload.resultId,
    fromStateVersion: current.stateVersion,
    changes,
  });
  await notifyComparisonUpdated(current.comparisonId);
}

export async function handleBroadcastResult(payload: CompareResultReport): Promise<void> {
  const current = await db.comparisonResults.get(payload.resultId);
  if (current) {
    const responseText = payload.responseText ?? current.responseText;
    await transitionResult({
      resultId: payload.resultId,
      fromStateVersion: current.stateVersion,
      changes: {
        status: payload.status,
        responseText,
        responseCharCount: responseText.length,
        maybeIncomplete: payload.maybeIncomplete ?? current.maybeIncomplete,
        turnIndexAtSubmit: payload.turnIndexAtSubmit ?? current.turnIndexAtSubmit,
        errorCode: payload.errorCode ?? null,
        errorMessage: payload.errorMessage ?? null,
        finishedAt: Date.now(),
      },
    });
    await notifyComparisonUpdated(current.comparisonId);
  }
  const waiter = pendingResults.get(payload.resultId);
  if (waiter) {
    pendingResults.delete(payload.resultId);
    waiter(payload);
  }
}

export async function settleComparison(
  comparisonId: string,
): Promise<Comparison['status'] | null> {
  const results = await db.comparisonResults
    .where('comparisonId')
    .equals(comparisonId)
    .toArray();
  const responders = results.filter((result) => result.role === 'responder');
  if (
    responders.some((result) =>
      isNonTerminalResultStatus(result.status) && result.status !== 'needs-login',
    )
  ) {
    return null;
  }
  const status = aggregateComparisonStatus(responders);
  const doneCount = responders.filter((result) => result.status === 'done').length;
  const errorCount = responders.filter((result) =>
    result.status === 'error' || result.status === 'needs-login',
  ).length;
  await db.comparisons.update(comparisonId, {
    status,
    resultCount: responders.length,
    doneCount,
    errorCount,
    finishedAt: Date.now(),
    updatedAt: Date.now(),
  });
  await notifyComparisonUpdated(comparisonId);
  return status;
}

export function decideSynthesis(
  comparison: Comparison,
  results: ComparisonResult[],
):
  | { run: false; reason: 'no-synthesizer' | 'too-few-usable' }
  | { run: true; platform: NonNullable<Comparison['synthesizerPlatform']>; sources: ComparisonResult[] } {
  if (!comparison.synthesizerPlatform) {
    return { run: false, reason: 'no-synthesizer' };
  }
  const platform = comparison.synthesizerPlatform;
  const sources = results.filter(isUsableResponderResult);
  if (sources.length < 2) {
    return { run: false, reason: 'too-few-usable' };
  }
  return { run: true, platform, sources };
}

async function maybeRunSynthesizer(comparisonId: string): Promise<void> {
  const comparison = await db.comparisons.get(comparisonId);
  if (!comparison) return;
  const results = await db.comparisonResults
    .where('comparisonId')
    .equals(comparisonId)
    .toArray();
  const decision = decideSynthesis(comparison, results);
  if (!decision.run) {
    if (comparison.synthesizerPlatform) {
      await db.comparisons.update(comparisonId, {
        synthesizerSourceIds: [],
        updatedAt: Date.now(),
      });
      await notifyComparisonUpdated(comparisonId);
    }
    return;
  }

  await db.comparisons.update(comparisonId, {
    status: 'synthesizing',
    updatedAt: Date.now(),
  });
  await notifyComparisonUpdated(comparisonId);

  const config = allConfigs.find((candidate) => candidate.id === decision.platform);
  if (!config || !isComparePlatformConfigured(config)) {
    const failed = await createSynthesizerResult({
      comparisonId,
      platform: decision.platform,
      promptText: '',
      sourceResultIds: decision.sources.map((result) => result.id),
    });
    await transitionResult({
      resultId: failed.id,
      fromStateVersion: 0,
      changes: {
        status: 'error',
        errorCode: 'platform_not_configured',
        errorMessage: 'Compare selectors have not been verified for this platform.',
        finishedAt: Date.now(),
      },
    });
    await db.comparisons.update(comparisonId, {
      synthesizerSourceIds: decision.sources.map((result) => result.id),
      updatedAt: Date.now(),
    });
    await notifyComparisonUpdated(comparisonId);
    return;
  }

  const settings = await getSettings();
  const sourceResultIds = decision.sources.map((result) => result.id);
  const promptText = buildSynthesizerPrompt({
    userPrompt: comparison.promptText,
    answers: decision.sources,
    maxAnswerChars: 8_000,
    template: settings.compareSynthesizerPromptTemplate ?? null,
  });
  const result = await createSynthesizerResult({
    comparisonId,
    platform: decision.platform,
    promptText,
    sourceResultIds,
  });
  await db.comparisons.update(comparisonId, {
    synthesizerSourceIds: sourceResultIds,
    updatedAt: Date.now(),
  });

  const tab = await chrome.tabs.create({
    windowId: comparison.windowId ?? undefined,
    url: config.newChatUrl,
    active: false,
  });
  if (tab.id === undefined) {
    await transitionResult({
      resultId: result.id,
      fromStateVersion: 0,
      changes: {
        status: 'error',
        errorCode: 'tab_create_failed',
        finishedAt: Date.now(),
      },
    });
    await notifyComparisonUpdated(comparisonId);
    return;
  }
  if (comparison.tabGroupId !== null && chrome.tabs.group) {
    await chrome.tabs.group({
      tabIds: [tab.id],
      groupId: comparison.tabGroupId,
    }).catch(() => {});
  }

  const job: CompareJob = {
    comparisonId,
    resultId: result.id,
    tabId: tab.id,
    platform: decision.platform,
    role: 'synthesizer',
    promptText,
    stateVersion: 0,
  };
  await chrome.storage.session.set(buildSessionHandoff([job]));
  await driveCompareJob(job);
}

async function notifyComparisonUpdated(comparisonId: string): Promise<void> {
  await chrome.runtime
    .sendMessage({ type: 'COMPARISON_UPDATED', payload: { comparisonId } })
    .catch(() => {});
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
