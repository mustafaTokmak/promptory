import { startCaptureEngine } from '../lib/capture-engine';
import { initCompareTab } from '../lib/inject-engine';
import { perplexityConfig } from '../lib/platforms-config';

export default defineContentScript({
  matches: perplexityConfig.matches,
  runAt: 'document_idle',
  main: () => {
    window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
    void initCompareTab(perplexityConfig).then((compareOwnsTab) => {
      if (!compareOwnsTab) startCaptureEngine(perplexityConfig);
    });
  },
});
