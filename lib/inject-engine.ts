import { getVisibleText, waitForStableContent } from './capture';
import { shouldSuppressPassiveCapture } from './capture-firewall';
import type { CompareJob, CompareResultReport } from './broadcast';
import type { CompareErrorCode, ComparisonResultStatus } from './types';
import type {
  ComparePlatformConfig,
  InputKind,
  SubmitStrategy,
} from './platforms-config';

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

const startedResultIds = new Set<string>();
const activeRunState = new Map<string, { aborted: boolean }>();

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

  // Rich editors (ProseMirror/tiptap on ChatGPT, Claude, Grok; Quill on
  // Gemini) own their DOM and may resync over direct mutations. execCommand
  // routes through the browser's editing pipeline, which these editors
  // handle natively — prefer it, fall back to direct mutation + events.
  const selection = window.getSelection();
  if (selection) {
    selection.removeAllRanges();
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.addRange(range);
  }
  let inserted = false;
  try {
    inserted =
      typeof document.execCommand === 'function' &&
      document.execCommand('insertText', false, value);
  } catch {
    inserted = false;
  }
  if (inserted && (element.textContent ?? '').includes(value)) return;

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
    // ChatGPT/Gemini mount the assistant container empty and stream text in a
    // beat later. Returning it while empty makes waitForStableContent resolve
    // on '' → a false "Empty response". Skip until it has visible text; the
    // caller polls, so the same element is returned once the first token lands.
    if (getVisibleText(element).trim().length === 0) continue;
    return element;
  }
  return null;
}

export async function initCompareTab(config: ComparePlatformConfig): Promise<boolean> {
  const tabId = await getCurrentTabIdFromHandshake();
  const decision = await shouldSuppressPassiveCapture(tabId);
  window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = decision.suppress;
  // Always register handlers and poll, even when the initial suppression check
  // came back false. The session handoff for this tab may not have been written
  // yet (handshake race), or a RUN_JOB push may have arrived before this content
  // script was listening — the poll self-heals both cases by claiming the job
  // from the background, and stops itself when no comparison is active.
  registerCompareContentHandlers(config, tabId);
  startJobPoll(config, tabId);
  return decision.suppress;
}

async function getCurrentTabIdFromHandshake(): Promise<number | undefined> {
  const response = await chrome.runtime
    .sendMessage({ type: 'GET_CURRENT_TAB_ID' })
    .catch(() => null);
  return typeof response?.tabId === 'number' ? response.tabId : undefined;
}

function registerCompareContentHandlers(
  config: ComparePlatformConfig,
  tabId: number | undefined,
): void {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'STOP_JOB') {
      window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = false;
      const resultId = message.payload?.resultId;
      if (typeof resultId === 'string') {
        const state = activeRunState.get(resultId);
        if (state) state.aborted = true;
      }
      sendResponse({ ok: true, tabId, platform: config.id });
      return true;
    }
    if (message?.type === 'RUN_JOB') {
      const job = message.payload?.job as CompareJob | undefined;
      if (job && !startedResultIds.has(job.resultId)) {
        startedResultIds.add(job.resultId);
        void runCompareJob(config, job);
      }
      sendResponse({ ok: true, tabId, platform: config.id });
      return true;
    }
    return false;
  });
}

function startJobPoll(config: ComparePlatformConfig, tabId: number | undefined): void {
  let attempts = 0;
  const timer = setInterval(() => {
    attempts += 1;
    if (attempts > 40) {
      clearInterval(timer);
      return;
    }
    chrome.runtime
      .sendMessage({ type: 'GET_JOB', payload: { tabId } })
      .then((response) => {
        const job = response?.job as CompareJob | null | undefined;
        if (job && !startedResultIds.has(job.resultId)) {
          startedResultIds.add(job.resultId);
          // Claiming a job means this tab is compare-owned; a late initial
          // suppression check could have left passive capture armed, so make
          // sure it is suppressed before we type.
          window.__PROMPTORY_COMPARE_SUPPRESS_PASSIVE__ = true;
          clearInterval(timer);
          void runCompareJob(config, job);
          return;
        }
        // No job for this tab and nothing running anywhere → stop polling so
        // normal browsing doesn't keep pinging the background.
        if (response && response.active === false) {
          clearInterval(timer);
        }
      })
      .catch(() => {});
  }, 500);
}

export async function runCompareJob(
  config: ComparePlatformConfig,
  job: CompareJob,
): Promise<void> {
  const runState = { aborted: false };
  activeRunState.set(job.resultId, runState);
  const banner = renderCompareBanner({
    onStop: () => {
      runState.aborted = true;
      void chrome.runtime.sendMessage({
        type: 'STOP_COMPARISON',
        payload: { comparisonId: job.comparisonId },
      });
    },
    onDontSubmit: () => {
      runState.aborted = true;
    },
  });

  const turnIndexAtSubmitRef = { value: null as number | null };
  try {
    if (config.composerSelectors.length === 0) {
      await reportResult(job, {
        status: 'error',
        errorCode: 'platform_not_configured',
        errorMessage: 'Compare selectors have not been verified for this platform.',
      });
      return;
    }

    const composer = await waitForComposer(config);
    if (!composer) {
      const loginVisible = queryFirstMatching(config.loginCheckSelectors) !== null;
      await reportResult(job, {
        status: loginVisible ? 'needs-login' : 'error',
        errorCode: loginVisible ? 'login_required' : 'composer_not_found',
      });
      return;
    }

    const assistantSnapshot = snapshotAssistantSignatures(
      queryAllMatching(config.assistantSelectors),
    );
    turnIndexAtSubmitRef.value = assistantSnapshot.size;

    await sendStatus(job.resultId, 'typing');
    throwIfAborted(runState);
    setComposerValue(composer as HTMLElement, config.inputKind, job.promptText);
    await sleep(300);
    if (runState.aborted) {
      await reportResult(job, {
        status: 'stopped',
        errorCode: 'orchestrator_stopped',
        turnIndexAtSubmit: turnIndexAtSubmitRef.value,
      });
      return;
    }

    const submitted = await submitPrompt(composer, config.submitStrategy);
    if (!submitted) {
      await reportResult(job, {
        status: 'error',
        errorCode: 'submit_control_not_found',
        turnIndexAtSubmit: turnIndexAtSubmitRef.value,
      });
      return;
    }

    await sendStatus(job.resultId, 'submitted');
    throwIfAborted(runState);

    const assistant = await waitForTargetAssistant({
      config,
      job,
      assistantSnapshot,
      runState,
    });
    if (!assistant) {
      await reportResult(job, {
        status: runState.aborted ? 'stopped' : 'error',
        errorCode: runState.aborted ? 'orchestrator_stopped' : 'turn_not_detected',
        turnIndexAtSubmit: turnIndexAtSubmitRef.value,
      });
      return;
    }

    await sendStatus(job.resultId, 'streaming');
    const startedAt = Date.now();
    const responseText = await waitForStableContent(
      assistant,
      config.doneHeuristic.minStableMs,
      config.doneHeuristic.maxWaitMs,
    );
    const maybeIncomplete = Date.now() - startedAt >= config.doneHeuristic.maxWaitMs - 50;
    const trimmed = responseText.trim();
    if (!trimmed) {
      await reportResult(job, {
        status: 'error',
        responseText: '',
        errorCode: 'response_empty',
        turnIndexAtSubmit: turnIndexAtSubmitRef.value,
      });
      return;
    }
    await reportResult(job, {
      status: maybeIncomplete ? 'partial' : 'done',
      responseText: trimmed,
      maybeIncomplete,
      turnIndexAtSubmit: turnIndexAtSubmitRef.value,
      errorCode: maybeIncomplete ? 'response_maybe_incomplete' : null,
    });
  } catch (err) {
    await reportResult(job, {
      status: runState.aborted ? 'stopped' : 'error',
      errorCode: runState.aborted ? 'orchestrator_stopped' : 'unknown',
      errorMessage: runState.aborted ? null : String(err),
      turnIndexAtSubmit: turnIndexAtSubmitRef.value,
    });
  } finally {
    banner.remove();
    activeRunState.delete(job.resultId);
  }
}

function renderCompareBanner(input: {
  onStop: () => void;
  onDontSubmit: () => void;
}): HTMLElement {
  document.getElementById('promptory-compare-banner')?.remove();
  const banner = document.createElement('div');
  banner.id = 'promptory-compare-banner';
  banner.style.cssText = [
    'position:fixed',
    'top:12px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:2147483647',
    'display:flex',
    'align-items:center',
    'gap:10px',
    'padding:10px 12px',
    'border:1px solid #d1d5db',
    'border-radius:8px',
    'background:#ffffff',
    'color:#111827',
    'font:13px system-ui,sans-serif',
    'box-shadow:0 10px 30px rgba(0,0,0,.16)',
  ].join(';');
  const text = document.createElement('span');
  text.textContent = 'Promptory Compare is typing your prompt…';
  const stop = document.createElement('button');
  stop.textContent = 'Stop';
  stop.type = 'button';
  stop.onclick = input.onStop;
  const dontSubmit = document.createElement('button');
  dontSubmit.textContent = "Don't submit";
  dontSubmit.type = 'button';
  dontSubmit.onclick = input.onDontSubmit;
  banner.append(text, stop, dontSubmit);
  document.body.append(banner);
  return banner;
}

async function waitForComposer(config: ComparePlatformConfig): Promise<Element | null> {
  const deadline = Date.now() + 15_000;
  while (Date.now() <= deadline) {
    const composer = queryFirstMatching(config.composerSelectors);
    if (composer) return composer;
    await sleep(250);
  }
  return null;
}

async function submitPrompt(
  composer: Element,
  strategy: SubmitStrategy,
): Promise<boolean> {
  if (strategy.kind === 'keyboard') {
    dispatchEnter(composer, strategy.modifiers);
    return true;
  }
  const button = await waitForSubmitButton(strategy.selectors);
  if (button) {
    (button as HTMLElement).click();
    return true;
  }
  if (strategy.kind === 'button-then-keyboard') {
    dispatchEnter(composer);
    return true;
  }
  return false;
}

async function waitForSubmitButton(selectors: string[]): Promise<Element | null> {
  const deadline = Date.now() + 5_000;
  while (Date.now() <= deadline) {
    const button = findEnabledSubmitButton(selectors);
    if (button) return button;
    await sleep(250);
  }
  return null;
}

function findEnabledSubmitButton(selectors: string[]): Element | null {
  for (const selector of selectors) {
    const matches = Array.from(document.querySelectorAll(selector));
    const enabled = matches.find((element) => {
      const html = element as HTMLElement;
      return !html.hasAttribute('disabled') && html.getAttribute('aria-disabled') !== 'true';
    });
    if (enabled) return enabled;
  }
  return null;
}

function dispatchEnter(
  element: Element,
  modifiers: Array<'Meta' | 'Ctrl' | 'Shift'> = [],
): void {
  const init: KeyboardEventInit = {
    key: 'Enter',
    code: 'Enter',
    bubbles: true,
    cancelable: true,
    metaKey: modifiers.includes('Meta'),
    ctrlKey: modifiers.includes('Ctrl'),
    shiftKey: modifiers.includes('Shift'),
  };
  element.dispatchEvent(new KeyboardEvent('keydown', init));
  element.dispatchEvent(new KeyboardEvent('keyup', init));
}

async function waitForTargetAssistant(input: {
  config: ComparePlatformConfig;
  job: CompareJob;
  assistantSnapshot: Set<string>;
  runState: { aborted: boolean };
}): Promise<Element | null> {
  const deadline = Date.now() + input.config.doneHeuristic.maxWaitMs;
  while (Date.now() <= deadline) {
    if (input.runState.aborted) return null;
    const found = findFirstAfterUserTurn({
      root: document.body,
      userSelectors: input.config.userSelectors,
      assistantSelectors: input.config.doneHeuristic.assistantSelectors,
      injectedPrompt: input.job.promptText,
      assistantSignaturesBeforeSubmit: input.assistantSnapshot,
    });
    if (found) return found;
    await sleep(500);
  }
  return null;
}

async function sendStatus(
  resultId: string,
  status: ComparisonResultStatus,
): Promise<void> {
  await chrome.runtime
    .sendMessage({
      type: 'JOB_STATUS',
      payload: { resultId, status, stateVersion: -1 },
    })
    .catch(() => {});
}

async function reportResult(
  job: CompareJob,
  report: Omit<CompareResultReport, 'comparisonId' | 'resultId'>,
): Promise<void> {
  await chrome.runtime
    .sendMessage({
      type: 'BROADCAST_RESULT',
      payload: {
        comparisonId: job.comparisonId,
        resultId: job.resultId,
        maybeIncomplete: false,
        ...report,
      },
    })
    .catch(() => {});
}

function throwIfAborted(runState: { aborted: boolean }): void {
  if (runState.aborted) throw new Error('orchestrator_stopped');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
