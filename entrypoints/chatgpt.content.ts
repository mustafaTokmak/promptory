import { startCaptureEngine } from '../lib/capture-engine';
import { initCompareTab } from '../lib/inject-engine';
import { chatgptConfig } from '../lib/platforms-config';

export default defineContentScript({
  matches: chatgptConfig.matches,
  runAt: 'document_idle',
  main: () => {
    window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
    void initCompareTab(chatgptConfig).then((compareOwnsTab) => {
      if (!compareOwnsTab) startCaptureEngine(chatgptConfig);
    });
  },
});
