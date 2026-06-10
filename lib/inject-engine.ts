import { getVisibleText } from './capture';
import { shouldSuppressPassiveCapture } from './capture-firewall';
import type { PlatformConfig } from './capture-engine';
import type { InputKind } from './platforms-config';

function dispatchEditableEvents(element: Element, value: string): void {
  element.dispatchEvent(
    new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertText',
      data: value,
    }),
  );
  element.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

export function setComposerValue(
  element: HTMLElement,
  inputKind: InputKind,
  value: string,
): void {
  if (inputKind === 'textarea') {
    const textarea = element as HTMLTextAreaElement;
    const descriptor = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    );
    descriptor?.set?.call(textarea, value);
    dispatchEditableEvents(textarea, value);
    return;
  }

  element.focus();
  element.textContent = value;
  dispatchEditableEvents(element, value);
}

export function signatureForAssistantElement(element: Element): string {
  return (
    element.getAttribute('data-message-id') ??
    element.getAttribute('data-testid') ??
    element.id ??
    Array.from(element.parentElement?.children ?? []).indexOf(element).toString()
  );
}

export function snapshotAssistantSignatures(elements: Element[]): Set<string> {
  return new Set(elements.map(signatureForAssistantElement));
}

export function queryFirstMatching(selectors: string[], root: ParentNode = document): Element | null {
  for (const selector of selectors) {
    const match = root.querySelector(selector);
    if (match) return match;
  }
  return null;
}

export function queryAllMatching(selectors: string[], root: ParentNode = document): Element[] {
  for (const selector of selectors) {
    const matches = Array.from(root.querySelectorAll(selector));
    if (matches.length > 0) return matches;
  }
  return [];
}

export function findFirstAfterUserTurn(input: {
  root: ParentNode;
  userSelectors: string[];
  assistantSelectors: string[];
  injectedPrompt: string;
  assistantSignaturesBeforeSubmit: Set<string>;
}): Element | null {
  const allMessages = Array.from(
    (input.root as Document | Element).querySelectorAll(
      [...input.userSelectors, ...input.assistantSelectors].join(','),
    ),
  );
  const userIndex = allMessages.findLastIndex((element) => {
    const matchesUser = input.userSelectors.some((selector) => element.matches(selector));
    return matchesUser && getVisibleText(element) === input.injectedPrompt.trim();
  });
  if (userIndex === -1) return null;

  for (const element of allMessages.slice(userIndex + 1)) {
    const matchesAssistant = input.assistantSelectors.some((selector) => element.matches(selector));
    if (!matchesAssistant) continue;
    if (input.assistantSignaturesBeforeSubmit.has(signatureForAssistantElement(element))) continue;
    return element;
  }
  return null;
}

export async function initCompareTab(config: PlatformConfig): Promise<boolean> {
  const tabId = await getCurrentTabIdFromHandshake();
  const decision = await shouldSuppressPassiveCapture(tabId);
  window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = decision.suppress;
  if (!decision.suppress) return false;
  registerCompareContentHandlers(config, tabId);
  return true;
}

async function getCurrentTabIdFromHandshake(): Promise<number | undefined> {
  const response = await chrome.runtime
    .sendMessage({ type: 'GET_CURRENT_TAB_ID' })
    .catch(() => null);
  return typeof response?.tabId === 'number' ? response.tabId : undefined;
}

function registerCompareContentHandlers(
  config: PlatformConfig,
  tabId: number | undefined,
): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'STOP_JOB') {
      window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
      sendResponse({ ok: true, tabId, platform: config.id });
      return true;
    }
    return false;
  });
}
