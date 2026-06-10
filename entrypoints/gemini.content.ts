import { startCaptureEngine } from '../lib/capture-engine';
import { initCompareTab } from '../lib/inject-engine';
import { geminiConfig } from '../lib/platforms-config';

export default defineContentScript({
  matches: geminiConfig.matches,
  runAt: 'document_idle',
  main: () => {
    window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
    void initCompareTab(geminiConfig).then((compareOwnsTab) => {
      if (!compareOwnsTab) startCaptureEngine(geminiConfig);
    });
  },
});
