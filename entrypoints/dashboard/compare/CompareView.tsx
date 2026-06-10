import { useEffect, useMemo, useState } from 'react';
import { createComparisonDraft } from '../../../lib/compare-storage';
import { db } from '../../../lib/db';
import type { AIPlatform, Comparison } from '../../../lib/types';
import { getPlatformInfo } from '../../../lib/platform';
import {
  acceptCompareFirstUse,
  getSettings,
} from '../../../lib/storage';
import { Button, Dialog, useToast } from '../../../components/ui';
import { CompareColumn } from './CompareColumn';
import { CompareHistory } from './CompareHistory';
import { ComparePreflightDialog } from './ComparePreflightDialog';
import { useCompareLiveQuery } from './useCompareLiveQuery';

const PLATFORMS: AIPlatform[] = ['chatgpt', 'gemini', 'claude', 'perplexity', 'grok', 'copilot'];

const GLOBAL_STATE_LABELS = {
  emptyHistory: 'Start a new comparison or open one from history.',
  newComparisonForm: 'New comparison',
  preflightConsent: 'Start comparison?',
  running: 'Running',
  synthesizing: 'Synthesizing',
  synthesizerSkipped: 'Synthesizer skipped because fewer than two answers succeeded.',
  completedDetail: 'Completed',
  partialDetail: 'Partial',
  interruptedRecover: 'Interrupted. You can run this comparison again.',
  stopConfirmation: 'Stop comparison?',
  permissionMissing: 'Promptory needs chrome.storage.session to run Compare.',
};

export function CompareView({ prefill }: { prefill?: string }) {
  const { toast } = useToast();
  const [promptText, setPromptText] = useState(prefill ?? '');
  const [selectedPlatforms, setSelectedPlatforms] = useState<AIPlatform[]>(PLATFORMS);
  const [synthesizerPlatform, setSynthesizerPlatform] = useState<AIPlatform | null>('chatgpt');
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [activeComparisonId, setActiveComparisonId] = useState<string | null>(null);
  const [history, setHistory] = useState<Comparison[]>([]);
  const [firstUse, setFirstUse] = useState(false);
  const { comparison, results, reload } = useCompareLiveQuery(activeComparisonId);

  const permissionMissing = typeof chrome.storage?.session === 'undefined';

  useEffect(() => {
    if (prefill !== undefined) setPromptText(prefill);
  }, [prefill]);

  useEffect(() => {
    getSettings().then((settings) => {
      setFirstUse(!settings.compareFirstUseAcceptedAt);
    });
  }, []);

  useEffect(() => {
    db.comparisons.orderBy('createdAt').reverse().limit(20).toArray().then(setHistory);
  }, [activeComparisonId, comparison?.status]);

  const synthResult = useMemo(() => results.find((result) => result.role === 'synthesizer'), [results]);
  const responderResults = useMemo(() => results.filter((result) => result.role === 'responder'), [results]);
  const loginStateByPlatform = useMemo(
    () => new Map(
      responderResults.map((result) => [result.platform, result.status === 'needs-login' ? 'signed-out' : 'unknown'] as const),
    ),
    [responderResults],
  );
  const synthesizerSkipped =
    comparison?.synthesizerPlatform !== null &&
    ['done', 'partial', 'error', 'stopped'].includes(comparison?.status ?? '') &&
    !synthResult;
  const activeLabel = getGlobalStateLabel(comparison);

  async function startDraft() {
    if (permissionMissing) {
      toast(GLOBAL_STATE_LABELS.permissionMissing, 'error');
      return;
    }
    if (!promptText.trim()) {
      toast('Enter a prompt first', 'error');
      return;
    }
    if (selectedPlatforms.length === 0) {
      toast('Pick at least one AI', 'error');
      return;
    }
    setPreflightOpen(true);
  }

  async function confirmStart() {
    if (firstUse) {
      await acceptCompareFirstUse();
      setFirstUse(false);
    }
    const draft = await createComparisonDraft({
      promptText: promptText.trim(),
      selectedPlatforms,
      synthesizerPlatform,
    });
    await db.comparisons.update(draft.id, {
      status: 'preflight',
      consentAcceptedAt: Date.now(),
      updatedAt: Date.now(),
    });
    setActiveComparisonId(draft.id);
    setPreflightOpen(false);
    const response = await chrome.runtime.sendMessage({ type: 'START_COMPARISON', payload: { comparisonId: draft.id } });
    if (!response?.ok) toast(response?.error ?? 'Comparison could not start', 'error');
    await reload();
  }

  function togglePlatform(platform: AIPlatform) {
    setSelectedPlatforms((current) =>
      current.includes(platform)
        ? current.filter((item) => item !== platform)
        : [...current, platform],
    );
  }

  async function confirmStopActive() {
    if (!activeComparisonId) return;
    await chrome.runtime.sendMessage({ type: 'STOP_COMPARISON', payload: { comparisonId: activeComparisonId } });
    setStopDialogOpen(false);
    await reload();
  }

  async function retryResult(resultId: string) {
    const response = await chrome.runtime.sendMessage({ type: 'RETRY_RESULT', payload: { resultId } });
    toast(response?.ok ? 'Retry queued' : response?.error ?? 'Retry failed', response?.ok ? 'success' : 'error');
    await reload();
  }

  return (
    <main className="flex flex-1 overflow-hidden bg-gray-50">
      <section className="flex w-80 flex-col gap-4 border-r border-gray-200 bg-white p-4">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">{GLOBAL_STATE_LABELS.newComparisonForm}</h2>
          {permissionMissing && (
            <p className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
              {GLOBAL_STATE_LABELS.permissionMissing}
            </p>
          )}
        </div>
        <textarea
          value={promptText}
          onChange={(event) => setPromptText(event.target.value)}
          className="min-h-40 rounded-lg border border-gray-200 p-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
          aria-label="Comparison prompt"
        />
        <div className="space-y-2">
          {PLATFORMS.map((platform) => {
            const info = getPlatformInfo(platform);
            const signedOut = loginStateByPlatform.get(platform) === 'signed-out';
            return (
              <label key={platform} className={`flex items-center gap-2 text-sm ${signedOut ? 'text-gray-400' : 'text-gray-700'}`}>
                <input
                  type="checkbox"
                  checked={selectedPlatforms.includes(platform)}
                  onChange={() => togglePlatform(platform)}
                  disabled={signedOut}
                />
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: info.color }} />
                <span>{info.label}</span>
                <span className="ml-auto text-xs text-gray-400">{signedOut ? 'sign in' : 'unknown'}</span>
              </label>
            );
          })}
        </div>
        <select
          value={synthesizerPlatform ?? ''}
          onChange={(event) => setSynthesizerPlatform(event.target.value ? event.target.value as AIPlatform : null)}
          className="rounded-md border border-gray-200 px-2 py-2 text-sm"
        >
          <option value="">Skip synthesizer</option>
          {PLATFORMS.map((platform) => (
            <option key={platform} value={platform}>Synthesize with {getPlatformInfo(platform).label}</option>
          ))}
        </select>
        <Button variant="primary" size="md" onClick={startDraft} disabled={permissionMissing}>Compare</Button>
        {comparison && ['running', 'synthesizing'].includes(comparison.status) && (
          <Button variant="danger" size="md" onClick={() => setStopDialogOpen(true)}>Stop</Button>
        )}
        <CompareHistory
          comparisons={history}
          onOpen={setActiveComparisonId}
          onRunAgain={(item) => {
            setPromptText(item.promptText);
            setSelectedPlatforms(item.selectedPlatforms);
            setSynthesizerPlatform(item.synthesizerPlatform);
          }}
        />
      </section>
      <section className="flex-1 overflow-auto p-6">
        {!comparison && <p className="text-sm text-gray-500">{GLOBAL_STATE_LABELS.emptyHistory}</p>}
        {comparison && (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Comparison</h2>
                <p className="text-sm text-gray-500">{activeLabel}</p>
              </div>
            </div>
            {comparison.status === 'stopped' && (
              <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                {GLOBAL_STATE_LABELS.interruptedRecover}
              </p>
            )}
            {synthesizerSkipped && (
              <p className="rounded-md border border-gray-200 bg-white px-3 py-2 text-sm text-gray-600">
                {GLOBAL_STATE_LABELS.synthesizerSkipped}
              </p>
            )}
            <div className="grid gap-4 xl:grid-cols-3">
              {responderResults.map((result) => (
                <CompareColumn key={result.id} result={result} onRetry={retryResult} />
              ))}
            </div>
            {synthResult && (
              <section className="rounded-lg border border-gray-200 bg-white p-4">
                <h3 className="text-sm font-semibold text-gray-900">AI-written summary of other AIs&apos; answers</h3>
                <p className="mt-3 whitespace-pre-wrap text-sm text-gray-700">{synthResult.responseText || synthResult.status}</p>
              </section>
            )}
          </div>
        )}
      </section>
      <ComparePreflightDialog
        open={preflightOpen}
        promptText={promptText}
        platforms={selectedPlatforms}
        firstUse={firstUse}
        loginStateByPlatform={loginStateByPlatform}
        onConfirm={confirmStart}
        onClose={() => setPreflightOpen(false)}
      />
      <Dialog
        open={stopDialogOpen}
        onClose={() => setStopDialogOpen(false)}
        title={GLOBAL_STATE_LABELS.stopConfirmation}
        description="This stops any unfinished columns. Completed answers stay saved in history."
        confirmLabel="Stop comparison"
        onConfirm={confirmStopActive}
        variant="danger"
      />
    </main>
  );
}

function getGlobalStateLabel(comparison: Comparison | null): string {
  if (!comparison) return GLOBAL_STATE_LABELS.emptyHistory;
  if (comparison.status === 'running') return GLOBAL_STATE_LABELS.running;
  if (comparison.status === 'synthesizing') return GLOBAL_STATE_LABELS.synthesizing;
  if (comparison.status === 'done') return GLOBAL_STATE_LABELS.completedDetail;
  if (comparison.status === 'partial') return GLOBAL_STATE_LABELS.partialDetail;
  if (comparison.status === 'stopped') return GLOBAL_STATE_LABELS.interruptedRecover;
  return comparison.status;
}
