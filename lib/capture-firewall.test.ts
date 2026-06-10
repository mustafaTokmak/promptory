import { describe, expect, it, vi } from 'vitest';
import { shouldSuppressPassiveCapture } from './capture-firewall';

describe('capture firewall decision', () => {
  it('suppresses passive capture when a compare tab job exists in session storage', async () => {
    vi.mocked(chrome.storage.session.get).mockResolvedValueOnce({
      'promptory.compare.tab.55': {
        comparisonId: 'comparison-1',
        resultId: 'result-1',
      },
    });

    await expect(shouldSuppressPassiveCapture(55)).resolves.toEqual({
      suppress: true,
      reason: 'job-present',
    });
  });
});
