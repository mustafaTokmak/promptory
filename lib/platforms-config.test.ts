import { describe, expect, it } from 'vitest';
import {
  allConfigs,
  isComparePlatformConfigured,
  validateComparePlatformConfig,
} from './platforms-config';

describe('compare platform config shape', () => {
  it('exposes compare fields for every configured platform', () => {
    expect(allConfigs.map((config) => config.id)).toEqual([
      'chatgpt',
      'gemini',
      'claude',
      'perplexity',
      'grok',
      'copilot',
    ]);
    for (const config of allConfigs) {
      expect(config.newChatUrl).toMatch(/^https:\/\//);
      expect(config.doneHeuristic.assistantSelectors).toEqual(config.assistantSelectors);
    }
  });

  it('marks a platform unconfigured when composer selectors are missing', () => {
    const errors = validateComparePlatformConfig({
      ...allConfigs[0],
      composerSelectors: [],
    });

    expect(errors).toContain('composerSelectors must include at least one verified selector');
  });

  it('treats every shipped platform as configured after live selector verification', () => {
    for (const config of allConfigs) {
      expect(
        { id: config.id, configured: isComparePlatformConfigured(config) },
      ).toEqual({ id: config.id, configured: true });
    }
  });
});
