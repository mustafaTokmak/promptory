import { startCaptureEngine } from '../lib/capture-engine';
import { initCompareTab } from '../lib/inject-engine';
import { claudeConfig } from '../lib/platforms-config';

export default defineContentScript({
  matches: claudeConfig.matches,
  runAt: 'document_idle',
  main: () => {
    window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
    void initCompareTab(claudeConfig).then((compareOwnsTab) => {
      if (!compareOwnsTab) startCaptureEngine(claudeConfig);
    });
  },
});
