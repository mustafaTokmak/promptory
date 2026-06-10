import { Copy, ExternalLink, RotateCw } from 'lucide-react';
import type { ComparisonResult } from '../../../lib/types';
import { compareErrorToUi } from '../../../lib/broadcast';
import { getPlatformInfo } from '../../../lib/platform';
import { Button, Spinner } from '../../../components/ui';

const COLUMN_STATE_LABELS: Record<ComparisonResult['status'], string> = {
  queued: 'Waiting to open.',
  opening: 'Opening tab.',
  'needs-login': 'Sign in required before Promptory can run this AI.',
  typing: 'Typing prompt.',
  submitted: 'Prompt submitted.',
  streaming: 'Reading answer.',
  done: 'Complete.',
  partial: 'Captured with possible missing content.',
  error: 'Error.',
  stopped: 'Stopped.',
};

export function CompareColumn({
  result,
  onRetry,
}: {
  result: ComparisonResult;
  onRetry: (resultId: string) => void;
}) {
  const info = getPlatformInfo(result.platform);
  const isBusy = ['queued', 'opening', 'typing', 'submitted', 'streaming'].includes(result.status);
  const error = result.errorCode ? compareErrorToUi(result.errorCode) : null;
  const stateLabel = result.status === 'partial' && result.maybeIncomplete
    ? COLUMN_STATE_LABELS.partial
    : COLUMN_STATE_LABELS[result.status];

  return (
    <section className="flex min-h-[360px] flex-col rounded-lg border border-gray-200 bg-white">
      <header className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: info.color }} />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-gray-900">{info.label}</h3>
            <p className="text-xs text-gray-500">{stateLabel}</p>
          </div>
        </div>
        {isBusy && <Spinner size={16} />}
      </header>
      <div className="flex-1 overflow-auto px-4 py-3 text-sm text-gray-700">
        {result.status === 'queued' && <p>{COLUMN_STATE_LABELS.queued}</p>}
        {result.status === 'opening' && <p>{COLUMN_STATE_LABELS.opening}</p>}
        {result.status === 'needs-login' && <p>{COLUMN_STATE_LABELS['needs-login']}</p>}
        {result.status === 'typing' && <p>{COLUMN_STATE_LABELS.typing}</p>}
        {result.status === 'submitted' && <p>{COLUMN_STATE_LABELS.submitted}</p>}
        {result.status === 'streaming' && <p className="whitespace-pre-wrap">{result.responseText || COLUMN_STATE_LABELS.streaming}</p>}
        {result.status === 'done' && <p className="whitespace-pre-wrap">{result.responseText}</p>}
        {result.status === 'partial' && (
          <div className="space-y-2">
            {result.maybeIncomplete && (
              <p className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-700">
                {COLUMN_STATE_LABELS.partial}
              </p>
            )}
            <p className="whitespace-pre-wrap">{result.responseText}</p>
          </div>
        )}
        {result.status === 'stopped' && <p>This column was stopped.</p>}
        {result.status === 'error' && (
          <div>
            <p className="font-medium text-gray-900">{error?.title ?? COLUMN_STATE_LABELS.error}</p>
            <p className="mt-1 text-gray-600">{error?.description ?? result.errorMessage}</p>
          </div>
        )}
      </div>
      <footer className="flex items-center gap-2 border-t border-gray-100 px-4 py-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => navigator.clipboard.writeText(result.responseText)}
          disabled={!result.responseText}
          title="Copy answer"
          aria-label="Copy answer"
        >
          <Copy className="h-4 w-4" />
        </Button>
        {result.tabId !== null && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => chrome.tabs.update(result.tabId!, { active: true })}
            title="Open AI tab"
            aria-label="Open AI tab"
          >
            <ExternalLink className="h-4 w-4" />
          </Button>
        )}
        {error?.retryable && (
          <Button variant="secondary" size="sm" onClick={() => onRetry(result.id)}>
            <RotateCw className="mr-1 h-3.5 w-3.5" />
            Retry
          </Button>
        )}
      </footer>
    </section>
  );
}
