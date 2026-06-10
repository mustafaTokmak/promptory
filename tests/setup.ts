import 'fake-indexeddb/auto';
import { vi } from 'vitest';

const runtimeOnMessageListeners = new Set<(...args: any[]) => void>();
const alarmsListeners = new Set<(alarm: chrome.alarms.Alarm) => void>();

vi.stubGlobal('chrome', {
  runtime: {
    id: 'test-extension',
    getURL: (path: string) => `chrome-extension://test-extension${path}`,
    getManifest: () => ({ version: '0.2.0' }),
    sendMessage: vi.fn(() => Promise.resolve({ ok: true })),
    onMessage: {
      addListener: vi.fn((listener: (...args: any[]) => void) => {
        runtimeOnMessageListeners.add(listener);
      }),
      removeListener: vi.fn((listener: (...args: any[]) => void) => {
        runtimeOnMessageListeners.delete(listener);
      }),
    },
  },
  storage: {
    session: {
      get: vi.fn(() => Promise.resolve({})),
      set: vi.fn(() => Promise.resolve()),
      remove: vi.fn(() => Promise.resolve()),
    },
  },
  alarms: {
    create: vi.fn(),
    onAlarm: {
      addListener: vi.fn((listener: (alarm: chrome.alarms.Alarm) => void) => {
        alarmsListeners.add(listener);
      }),
    },
  },
  tabs: {
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    sendMessage: vi.fn(),
    group: vi.fn(),
    get: vi.fn(),
  },
  windows: {
    create: vi.fn(),
    get: vi.fn(),
  },
});

afterEach(() => {
  document.body.innerHTML = '';
});
