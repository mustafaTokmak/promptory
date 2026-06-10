import { startCaptureEngine } from '../lib/capture-engine';
import { initCompareTab } from '../lib/inject-engine';
import { grokConfig } from '../lib/platforms-config';

export default defineContentScript({
  matches: grokConfig.matches,
  runAt: 'document_idle',
  main: () => {
    window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
    void initCompareTab(grokConfig).then((compareOwnsTab) => {
      if (!compareOwnsTab) startCaptureEngine(grokConfig);
    });
  },
});
