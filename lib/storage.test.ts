import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import { addPrompt } from './storage';

describe('compare capture upload firewall', () => {
  beforeEach(async () => {
    await db.delete();
    await db.open();
    await db.settings.put({
      id: 1,
      consentGiven: true,
      consentTimestamp: 1,
      reviewPromptShown: false,
      onboardingShown: true,
      onboardingShownAt: 1,
      analyticsConsent: false,
      analyticsConsentAt: null,
      clientId: 'test-client',
    });
  });

  it('forces compare-origin prompt rows to skipped even when community consent is on', async () => {
    const id = await addPrompt({
      platform: 'chatgpt',
      promptText: '[Promptory Compare] question',
      responseText: 'answer',
      sourceUrl: 'https://chatgpt.com/?promptoryCompare=1',
      threadId: 'thread-1',
      isRegenerated: false,
      captureOrigin: 'compare',
    });

    expect(await db.prompts.get(id!)).toMatchObject({
      uploadStatus: 'skipped',
    });
  });
});
