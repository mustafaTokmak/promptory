import { db } from './db';
import type {
  AIPlatform,
  Comparison,
  ComparisonResult,
  ComparisonResultStatus,
} from './types';

export async function createComparisonDraft(input: {
  promptText: string;
  selectedPlatforms: AIPlatform[];
  synthesizerPlatform: AIPlatform | null;
}): Promise<Comparison> {
  const now = Date.now();
  const comparison: Comparison = {
    id: crypto.randomUUID(),
    promptText: input.promptText,
    promptCharCount: input.promptText.length,
    selectedPlatforms: input.selectedPlatforms,
    synthesizerPlatform: input.synthesizerPlatform,
    synthesizerSourceIds: [],
    status: 'draft',
    stoppedReason: null,
    windowId: null,
    tabGroupId: null,
    runMode: 'manual-v1',
    consentAcceptedAt: null,
    resultCount: 0,
    doneCount: 0,
    errorCount: 0,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    updatedAt: now,
  };
  await db.comparisons.add(comparison);
  return comparison;
}

export async function createResponderResult(input: {
  comparisonId: string;
  platform: AIPlatform;
  promptText: string;
}): Promise<ComparisonResult> {
  const now = Date.now();
  const result: ComparisonResult = {
    id: crypto.randomUUID(),
    comparisonId: input.comparisonId,
    platform: input.platform,
    role: 'responder',
    status: 'queued',
    tabId: null,
    turnIndexAtSubmit: null,
    modelLabel: null,
    promptText: input.promptText,
    responseText: '',
    responseCharCount: 0,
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
    updatedAt: now,
  };
  await db.comparisonResults.add(result);
  return result;
}

export async function createSynthesizerResult(input: {
  comparisonId: string;
  platform: AIPlatform;
  promptText: string;
  sourceResultIds: string[];
}): Promise<ComparisonResult> {
  const now = Date.now();
  const result: ComparisonResult = {
    id: crypto.randomUUID(),
    comparisonId: input.comparisonId,
    platform: input.platform,
    role: 'synthesizer',
    status: 'queued',
    tabId: null,
    turnIndexAtSubmit: null,
    modelLabel: null,
    promptText: input.promptText,
    responseText: '',
    responseCharCount: 0,
    maybeIncomplete: false,
    sourceResultIds: input.sourceResultIds,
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
    updatedAt: now,
  };
  await db.comparisonResults.add(result);
  return result;
}

export async function transitionResult(input: {
  resultId: string;
  fromStateVersion: number;
  changes: Partial<Omit<ComparisonResult, 'id' | 'stateVersion'>>;
}): Promise<boolean> {
  return db.transaction('rw', db.comparisonResults, async () => {
    const current = await db.comparisonResults.get(input.resultId);
    if (!current) return false;
    if (current.stateVersion !== input.fromStateVersion) return false;

    await db.comparisonResults.update(input.resultId, {
      ...input.changes,
      stateVersion: current.stateVersion + 1,
      updatedAt: Date.now(),
    });
    return true;
  });
}

export async function markComparisonStarted(
  comparisonId: string,
  values: Pick<Comparison, 'windowId' | 'tabGroupId'>,
): Promise<void> {
  await db.comparisons.update(comparisonId, {
    ...values,
    status: 'running',
    startedAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export async function listNonTerminalComparisons(): Promise<Comparison[]> {
  return db.comparisons
    .filter((comparison) => !['done', 'partial', 'error', 'stopped'].includes(comparison.status))
    .toArray();
}

export function isUsableResponderResult(result: ComparisonResult): boolean {
  return (
    result.role === 'responder' &&
    (result.status === 'done' || result.status === 'partial') &&
    result.responseText.trim().length > 0
  );
}

export function aggregateComparisonStatus(results: ComparisonResult[]): Comparison['status'] {
  const responders = results.filter((result) => result.role === 'responder');
  const successCount = responders.filter((result) => result.status === 'done').length;
  const partialCount = responders.filter((result) => result.status === 'partial').length;
  const stoppedCount = responders.filter((result) => result.status === 'stopped').length;
  if (responders.length > 0 && stoppedCount === responders.length) return 'stopped';
  if (successCount === responders.length && responders.length > 0) return 'done';
  if (successCount + partialCount > 0) return 'partial';
  return 'error';
}

export function isNonTerminalResultStatus(status: ComparisonResultStatus): boolean {
  return !['done', 'partial', 'error', 'stopped'].includes(status);
}
