import type { PlatformConfig } from './capture-engine';

export type InputKind = 'textarea' | 'contenteditable' | 'prosemirror' | 'lexical';

export type SubmitStrategy =
  | { kind: 'button'; selectors: string[] }
  | { kind: 'keyboard'; key: 'Enter'; modifiers?: Array<'Meta' | 'Ctrl' | 'Shift'> }
  | { kind: 'button-then-keyboard'; selectors: string[]; fallbackKey: 'Enter' };

export interface DoneHeuristic {
  assistantSelectors: string[];
  streamingSelectors?: string[];
  minStableMs: number;
  maxWaitMs: number;
  emptyGraceMs: number;
}

export interface ComparePlatformConfig extends PlatformConfig {
  newChatUrl: string;
  inputKind: InputKind;
  composerSelectors: string[];
  submitStrategy: SubmitStrategy;
  doneHeuristic: DoneHeuristic;
  loginCheckSelectors: string[];
  modelLabelSelectors?: string[];
}

export function validateComparePlatformConfig(config: ComparePlatformConfig): string[] {
  const errors: string[] = [];
  if (config.composerSelectors.length === 0) {
    errors.push('composerSelectors must include at least one verified selector');
  }
  if (config.loginCheckSelectors.length === 0) {
    errors.push('loginCheckSelectors must include at least one verified selector');
  }
  if (config.submitStrategy.kind !== 'keyboard' && config.submitStrategy.selectors.length === 0) {
    errors.push('submit button selectors must include at least one verified selector');
  }
  if (config.doneHeuristic.maxWaitMs <= config.doneHeuristic.minStableMs) {
    errors.push('doneHeuristic.maxWaitMs must be greater than minStableMs');
  }
  return errors;
}

export function isComparePlatformConfigured(config: ComparePlatformConfig): boolean {
  return validateComparePlatformConfig(config).length === 0;
}

/**
 * Platform configurations for the capture engine.
 *
 * To add a new AI platform:
 *   1. Add its ID to AIPlatform in types.ts
 *   2. Add a config entry here
 *   3. Add platform info (label/color) in platform.ts
 *   4. Create entrypoints/<name>.content.ts importing this config
 *   5. Add host_permissions in wxt.config.ts
 */

export const chatgptConfig: ComparePlatformConfig = {
  id: 'chatgpt',
  name: 'ChatGPT',
  matches: ['https://chat.openai.com/*', 'https://chatgpt.com/*'],
  userSelectors: [
    '[data-message-author-role="user"]',
  ],
  assistantSelectors: [
    '[data-message-author-role="assistant"]',
  ],
  newChatUrl: 'https://chatgpt.com/',
  inputKind: 'prosemirror',
  // Verified live 2026-06-08: #prompt-textarea is a ProseMirror contenteditable div.
  composerSelectors: [
    '#prompt-textarea',
    'form div.ProseMirror[contenteditable="true"]',
  ],
  submitStrategy: {
    kind: 'button-then-keyboard',
    selectors: ['button[data-testid="send-button"]', '#composer-submit-button'],
    fallbackKey: 'Enter',
  },
  doneHeuristic: {
    assistantSelectors: ['[data-message-author-role="assistant"]'],
    streamingSelectors: ['button[data-testid="stop-button"]'],
    minStableMs: 800,
    maxWaitMs: 90_000,
    emptyGraceMs: 5_000,
  },
  // Best-effort (logged-out DOM not observable from a logged-in session).
  loginCheckSelectors: ['[data-testid="login-button"]', '[data-testid="mobile-login-button"]'],
  modelLabelSelectors: ['[data-testid="model-switcher-dropdown-button"]'],
};

export const geminiConfig: ComparePlatformConfig = {
  id: 'gemini',
  name: 'Gemini',
  matches: ['https://gemini.google.com/*'],
  userSelectors: [
    'user-query',
    '[data-turn-role="user"]',
    '.query-text',
    '.user-query-container',
  ],
  assistantSelectors: [
    'model-response',
    '[data-turn-role="model"]',
    '.response-text',
    '.response-container',
    'message-content',
  ],
  newChatUrl: 'https://gemini.google.com/app',
  inputKind: 'contenteditable',
  // Verified live 2026-06-08: Quill editor inside <rich-textarea>.
  composerSelectors: [
    'rich-textarea .ql-editor[contenteditable="true"]',
    '.ql-editor[contenteditable="true"]',
  ],
  submitStrategy: {
    kind: 'button-then-keyboard',
    selectors: ['button[aria-label="Send message"]', 'button.send-button'],
    fallbackKey: 'Enter',
  },
  doneHeuristic: {
    assistantSelectors: [
      'model-response',
      '[data-turn-role="model"]',
      '.response-text',
      '.response-container',
      'message-content',
    ],
    streamingSelectors: [],
    minStableMs: 1_000,
    maxWaitMs: 90_000,
    emptyGraceMs: 5_000,
  },
  // Best-effort: Gemini requires Google sign-in; logged-out shows a Sign in link.
  loginCheckSelectors: ['a[aria-label*="Sign in" i]', 'a[href*="accounts.google.com/ServiceLogin"]'],
  modelLabelSelectors: ['[data-test-id="bard-mode-menu-button"]', '.current-mode-title'],
};

export const claudeConfig: ComparePlatformConfig = {
  id: 'claude',
  name: 'Claude',
  matches: ['https://claude.ai/*'],
  userSelectors: [
    '[data-testid="user-message"]',
    // ~= matches the WHOLE class name as a token, not a substring.
    // [class*=...] would also match font-user-message-body etc.
    '[class~="!font-user-message"]',
    '[class~="font-user-message"]',
  ],
  assistantSelectors: [
    '[data-testid="assistant-message"]',
    // Outer container only — `[class*=...]` wrongly also matched the
    // inner `.font-claude-response-body` paragraph elements, causing
    // capture to grab only the last paragraph.
    '[class~="font-claude-response"]',
    '[class~="font-claude-message"]', // legacy fallback
  ],
  newChatUrl: 'https://claude.ai/new',
  inputKind: 'prosemirror',
  // Verified live 2026-06-08: tiptap ProseMirror div with data-testid="chat-input".
  composerSelectors: [
    '[data-testid="chat-input"]',
    'div[aria-label*="prompt to Claude" i][contenteditable="true"]',
    'fieldset div.ProseMirror[contenteditable="true"]',
  ],
  submitStrategy: {
    kind: 'button-then-keyboard',
    // Send button only renders once the composer has content.
    selectors: ['button[aria-label="Send message"]'],
    fallbackKey: 'Enter',
  },
  doneHeuristic: {
    assistantSelectors: [
      '[data-testid="assistant-message"]',
      '[class~="font-claude-response"]',
      '[class~="font-claude-message"]',
    ],
    streamingSelectors: ['button[aria-label="Stop response"]'],
    minStableMs: 800,
    maxWaitMs: 90_000,
    emptyGraceMs: 5_000,
  },
  // Best-effort: /new redirects to a login page with an email field when signed out.
  loginCheckSelectors: ['input[type="email"]', 'button[data-testid="login-with-google"]'],
  modelLabelSelectors: ['[data-testid="model-selector-dropdown"]'],
};

export const perplexityConfig: ComparePlatformConfig = {
  id: 'perplexity',
  name: 'Perplexity',
  matches: ['https://www.perplexity.ai/*'],
  // Perplexity 2026 DOM:
  //   user prompt = <h1 class="group/query ...">
  //   answer body = <div id="markdown-content-N"> (incrementing per turn)
  // The legacy [data-testid=...] selectors no longer match.
  userSelectors: [
    'h1[class*="group/query"]',
    '[class*="group/query"]',
    '[data-testid="query-text"]', // legacy fallback
  ],
  assistantSelectors: [
    '[id^="markdown-content-"]',
    '[data-testid="answer-text"]', // legacy fallback
  ],
  debounceMs: 2000, // Perplexity streams sources/citations after the main answer
  newChatUrl: 'https://www.perplexity.ai/',
  inputKind: 'contenteditable',
  // Verified live 2026-06-08: contenteditable div #ask-input (role="textbox").
  composerSelectors: [
    '#ask-input',
    'div[role="textbox"][contenteditable="true"]',
  ],
  submitStrategy: {
    kind: 'button-then-keyboard',
    // Submit button only renders once the composer has content.
    selectors: ['button[aria-label="Submit"]'],
    fallbackKey: 'Enter',
  },
  doneHeuristic: {
    assistantSelectors: [
      '[id^="markdown-content-"]',
      '[data-testid="answer-text"]',
    ],
    streamingSelectors: [],
    minStableMs: 2_000,
    maxWaitMs: 120_000,
    emptyGraceMs: 8_000,
  },
  // Best-effort: Perplexity is usable signed-out, so login detection is informational.
  loginCheckSelectors: ['[data-testid="login-button"]', 'button[data-testid="sign-in-button"]'],
  modelLabelSelectors: [],
};

export const grokConfig: ComparePlatformConfig = {
  id: 'grok',
  name: 'Grok',
  matches: ['https://grok.com/*', 'https://x.com/i/grok*'],
  // On x.com, only run inside the Grok UI
  pathFilter: (pathname) =>
    !pathname.startsWith('/') || pathname.startsWith('/i/grok') || pathname === '/' || !pathname.match(/\/\w+\/status/),
  userSelectors: [
    '[data-testid="user-message"]',
    '.user-message',
    '[class*="user-message"]',
    '.message-bubble.user',
  ],
  assistantSelectors: [
    // Most specific — only the rendered markdown response, excludes the
    // "View code executions" button and other UI chrome at the bottom of
    // [data-testid="assistant-message"] which would otherwise leak text
    // like "Executing code1 line" into the captured response.
    '.response-content-markdown',
    '[class*="response-content"]',
    '[data-testid="assistant-message"]',
    '.assistant-message',
    '[class*="assistant-message"]',
    '.message-bubble.assistant',
  ],
  debounceMs: 1000, // Grok streams more slowly on x.com
  newChatUrl: 'https://grok.com/',
  // Verified live 2026-06-08: tiptap ProseMirror, NOT a textarea (the bare
  // <textarea> on the page is an unrelated hidden element).
  inputKind: 'prosemirror',
  composerSelectors: [
    'div[contenteditable="true"][aria-label*="Grok" i]',
    'div.tiptap.ProseMirror[contenteditable="true"]',
  ],
  submitStrategy: {
    kind: 'button-then-keyboard',
    selectors: ['button[data-testid="chat-submit"]', 'button[type="submit"][aria-label*="Submit" i]'],
    fallbackKey: 'Enter',
  },
  doneHeuristic: {
    assistantSelectors: [
      '.response-content-markdown',
      '[class*="response-content"]',
      '[data-testid="assistant-message"]',
      '.assistant-message',
      '[class*="assistant-message"]',
      '.message-bubble.assistant',
    ],
    streamingSelectors: [],
    minStableMs: 1_000,
    maxWaitMs: 120_000,
    emptyGraceMs: 8_000,
  },
  // Best-effort: grok.com signed-out shows a sign-in link.
  loginCheckSelectors: ['a[href*="sign-in"]', 'a[href*="signin"]'],
  modelLabelSelectors: [],
};

export const copilotConfig: ComparePlatformConfig = {
  id: 'copilot',
  name: 'Copilot',
  matches: ['https://copilot.microsoft.com/*'],
  userSelectors: [
    // Current Copilot (2026): user message container has role="article" with id ending in "-user-message"
    '[role="article"][id$="-user-message"]',
    // Legacy fallbacks
    '[data-testid="user-message"]',
    '[data-author="user"]',
    'cib-user-message',
  ],
  assistantSelectors: [
    '[data-testid="ai-message"]',
    '[data-content="ai-message"]',
    // Legacy fallbacks
    '[data-author="bot"]',
    '[data-author="assistant"]',
    'cib-message[source="bot"]',
  ],
  newChatUrl: 'https://copilot.microsoft.com/',
  inputKind: 'textarea',
  // Verified live 2026-06-08: true <textarea id="userInput">.
  composerSelectors: [
    '#userInput',
    'textarea[data-testid="composer-input"]',
  ],
  submitStrategy: {
    kind: 'button-then-keyboard',
    selectors: ['button[data-testid="submit-button"]', 'button[aria-label="Submit message"]'],
    fallbackKey: 'Enter',
  },
  doneHeuristic: {
    assistantSelectors: [
      '[data-testid="ai-message"]',
      '[data-content="ai-message"]',
      '[data-author="bot"]',
      '[data-author="assistant"]',
      'cib-message[source="bot"]',
    ],
    streamingSelectors: [],
    minStableMs: 1_000,
    maxWaitMs: 90_000,
    emptyGraceMs: 5_000,
  },
  // Verified live 2026-06-08. Note: Copilot is usable signed-out and still
  // shows this header button — the engine only consults loginCheckSelectors
  // when the composer is missing, so this cannot false-positive.
  loginCheckSelectors: ['[data-testid="sign-in-exp-landing-header-button"]'],
  modelLabelSelectors: [],
};

export const allConfigs = [
  chatgptConfig,
  geminiConfig,
  claudeConfig,
  perplexityConfig,
  grokConfig,
  copilotConfig,
];
