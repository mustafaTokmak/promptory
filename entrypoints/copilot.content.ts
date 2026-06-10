import { startCaptureEngine } from '../lib/capture-engine';
import { initCompareTab } from '../lib/inject-engine';
import { copilotConfig } from '../lib/platforms-config';

export default defineContentScript({
  matches: copilotConfig.matches,
  runAt: 'document_idle',
  main: () => {
    window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
    void initCompareTab(copilotConfig).then((compareOwnsTab) => {
      if (!compareOwnsTab) startCaptureEngine(copilotConfig);
    });
  },
});
