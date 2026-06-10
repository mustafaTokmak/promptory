import type { Comparison } from '../../../lib/types';
import { Button } from '../../../components/ui';

export function CompareHistory({
  comparisons,
  onOpen,
  onRunAgain,
}: {
  comparisons: Comparison[];
  onOpen: (comparisonId: string) => void;
  onRunAgain: (comparison: Comparison) => void;
}) {
  if (comparisons.length === 0) {
    return <p className="text-sm text-gray-500">No comparisons yet.</p>;
  }

  return (
    <div className="space-y-2">
      {comparisons.map((comparison) => (
        <div key={comparison.id} className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 py-2">
          <button className="min-w-0 text-left" onClick={() => onOpen(comparison.id)}>
            <p className="truncate text-sm font-medium text-gray-900">{comparison.promptText}</p>
            <p className="text-xs text-gray-500">
              {comparison.status}{comparison.stoppedReason ? ` - ${comparison.stoppedReason}` : ''}
            </p>
          </button>
          <Button variant="secondary" size="sm" onClick={() => onRunAgain(comparison)}>
            Run again
          </Button>
        </div>
      ))}
    </div>
  );
}
