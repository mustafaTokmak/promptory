export interface CaptureFirewallDecision {
  suppress: boolean;
  reason: 'job-present' | 'job-absent' | 'storage-error';
}

export function compareSessionTabKey(tabId: number): string {
  return `promptory.compare.tab.${tabId}`;
}

export async function shouldSuppressPassiveCapture(
  tabId: number | undefined,
): Promise<CaptureFirewallDecision> {
  if (tabId === undefined) return { suppress: false, reason: 'job-absent' };
  try {
    const key = compareSessionTabKey(tabId);
    const values = await chrome.storage.session.get(key);
    return values[key]
      ? { suppress: true, reason: 'job-present' }
      : { suppress: false, reason: 'job-absent' };
  } catch {
    return { suppress: true, reason: 'storage-error' };
  }
}
