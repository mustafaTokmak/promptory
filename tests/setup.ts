import 'fake-indexeddb/auto';
import { vi } from 'vitest';

const runtimeOnMessageListeners = new Set<(...args: unknown[]) => void>();
const alarmsListeners = new Set<(alarm: chrome.alarms.Alarm) => void>();

declare global {
  namespace chrome {
    namespace storage {
      interface StorageArea {
        get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
        set(items: Record<string, unknown>): Promise<void>;
        remove(keys: string | string[]): Promise<void>;
      }
    }
  }
}

const sessionGetMock = vi.fn<chrome.storage.StorageArea['get']>(() =>
  Promise.resolve({}),
);
const sessionSetMock = vi.fn<chrome.storage.StorageArea['set']>(() =>
  Promise.resolve(),
);
const sessionRemoveMock = vi.fn<chrome.storage.StorageArea['remove']>(() =>
  Promise.resolve(),
);

vi.stubGlobal('chrome', {
  runtime: {
    id: 'test-extension',
    getURL: (path: string) => `chrome-extension://test-extension${path}`,
    getManifest: () => ({ version: '0.2.0' }),
    sendMessage: vi.fn(() => Promise.resolve({ ok: true })),
    onMessage: {
      addListener: vi.fn((listener: (...args: unknown[]) => void) => {
        runtimeOnMessageListeners.add(listener);
      }),
      removeListener: vi.fn((listener: (...args: unknown[]) => void) => {
        runtimeOnMessageListeners.delete(listener);
      }),
    },
  },
  storage: {
    session: {
      get: sessionGetMock,
      set: sessionSetMock,
      remove: sessionRemoveMock,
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
