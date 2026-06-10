import { useCallback, useEffect, useState } from 'react';
import { db } from '../../../lib/db';
import type { Comparison, ComparisonResult } from '../../../lib/types';

export function useCompareLiveQuery(comparisonId: string | null) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [results, setResults] = useState<ComparisonResult[]>([]);

  const load = useCallback(async () => {
    if (!comparisonId) {
      setComparison(null);
      setResults([]);
      return;
    }
    const [nextComparison, nextResults] = await Promise.all([
      db.comparisons.get(comparisonId),
      db.comparisonResults.where('comparisonId').equals(comparisonId).toArray(),
    ]);
    setComparison(nextComparison ?? null);
    setResults(nextResults);
  }, [comparisonId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = setInterval(() => void load(), 1500);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const listener = (message: { type?: string; payload?: { comparisonId?: string } }) => {
      if (message.type === 'COMPARISON_UPDATED' && message.payload?.comparisonId === comparisonId) {
        void load();
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [comparisonId, load]);

  return { comparison, results, reload: load };
}
