import { describe, expect, it, vi } from 'vitest';
import {
  findFirstAfterUserTurn,
  setComposerValue,
  snapshotAssistantSignatures,
} from './inject-engine';

describe('inject engine pure helpers', () => {
  it('sets textarea value and dispatches input and change events', () => {
    document.body.innerHTML = '<textarea id="composer"></textarea>';
    const textarea = document.querySelector('textarea')!;
    const input = vi.fn();
    const change = vi.fn();
    textarea.addEventListener('input', input);
    textarea.addEventListener('change', change);

    setComposerValue(textarea, 'textarea', 'hello from compare');

    expect(textarea.value).toBe('hello from compare');
    expect(input).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('sets contenteditable text and dispatches beforeinput and input events', () => {
    document.body.innerHTML = '<div id="composer" contenteditable="true"></div>';
    const composer = document.querySelector('div')!;
    const beforeinput = vi.fn();
    const input = vi.fn();
    composer.addEventListener('beforeinput', beforeinput);
    composer.addEventListener('input', input);

    setComposerValue(composer, 'contenteditable', 'rich text prompt');

    expect(composer.textContent).toBe('rich text prompt');
    expect(beforeinput).toHaveBeenCalledTimes(1);
    expect(input).toHaveBeenCalledTimes(1);
  });

  it('prefers execCommand insertText for rich editors when available', () => {
    document.body.innerHTML = '<div id="composer" contenteditable="true"></div>';
    const composer = document.querySelector('div')!;
    const execCommand = vi.fn().mockImplementation((cmd: string, _ui: boolean, value: string) => {
      composer.textContent = value; // simulate the browser applying the insert
      return true;
    });
    (document as Document & { execCommand: typeof execCommand }).execCommand = execCommand;

    setComposerValue(composer, 'prosemirror', 'pm prompt');

    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'pm prompt');
    expect(composer.textContent).toBe('pm prompt');
    Reflect.deleteProperty(document, 'execCommand');
  });

  it('falls back to textContent and events when execCommand fails', () => {
    document.body.innerHTML = '<div id="composer" contenteditable="true"></div>';
    const composer = document.querySelector('div')!;
    const execCommand = vi.fn().mockReturnValue(false);
    (document as Document & { execCommand: typeof execCommand }).execCommand = execCommand;
    const input = vi.fn();
    composer.addEventListener('input', input);

    setComposerValue(composer, 'prosemirror', 'fallback prompt');

    expect(composer.textContent).toBe('fallback prompt');
    expect(input).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(document, 'execCommand');
  });

  it('captures the first assistant after the matching injected user turn', () => {
    document.body.innerHTML = `
      <main>
        <article data-message-author-role="assistant" data-message-id="old-a">old answer</article>
        <article data-message-author-role="user">Please compare</article>
        <article data-message-author-role="assistant" data-message-id="new-a">new answer</article>
        <article data-message-author-role="assistant" data-message-id="late-badge">late badge</article>
      </main>
    `;

    const oldAssistant = document.querySelector('[data-message-id="old-a"]')!;
    const before = snapshotAssistantSignatures([oldAssistant]);
    const found = findFirstAfterUserTurn({
      root: document.body,
      userSelectors: ['[data-message-author-role="user"]'],
      assistantSelectors: ['[data-message-author-role="assistant"]'],
      injectedPrompt: 'Please compare',
      assistantSignaturesBeforeSubmit: before,
    });

    expect(found?.getAttribute('data-message-id')).toBe('new-a');
  });

  it('captures the fresh assistant when the injected prompt text appeared earlier', () => {
    document.body.innerHTML = `
      <main>
        <article data-message-author-role="user">Please compare</article>
        <article data-message-author-role="assistant" data-message-id="old-answer">old answer</article>
        <article data-message-author-role="user">Different prompt</article>
        <article data-message-author-role="assistant" data-message-id="middle-answer">middle answer</article>
        <article data-message-author-role="user">Please compare</article>
        <article data-message-author-role="assistant" data-message-id="fresh-answer">fresh answer</article>
      </main>
    `;

    const oldAnswer = document.querySelector('[data-message-id="old-answer"]')!;
    const middleAnswer = document.querySelector('[data-message-id="middle-answer"]')!;
    const before = snapshotAssistantSignatures([oldAnswer, middleAnswer]);
    const found = findFirstAfterUserTurn({
      root: document.body,
      userSelectors: ['[data-message-author-role="user"]'],
      assistantSelectors: ['[data-message-author-role="assistant"]'],
      injectedPrompt: 'Please compare',
      assistantSignaturesBeforeSubmit: before,
    });

    expect(found?.getAttribute('data-message-id')).toBe('fresh-answer');
  });

  it('skips an empty streaming assistant container until it has visible text', () => {
    // ChatGPT/Gemini render the assistant container BEFORE streaming text in.
    // Capturing it while empty yields a false "Empty response".
    document.body.innerHTML = `
      <main>
        <article data-message-author-role="user">Please compare</article>
        <article data-message-author-role="assistant" data-message-id="streaming"></article>
      </main>
    `;
    const found = findFirstAfterUserTurn({
      root: document.body,
      userSelectors: ['[data-message-author-role="user"]'],
      assistantSelectors: ['[data-message-author-role="assistant"]'],
      injectedPrompt: 'Please compare',
      assistantSignaturesBeforeSubmit: new Set<string>(),
    });

    expect(found).toBeNull();
  });

  it('returns the streaming assistant once it has visible text', () => {
    document.body.innerHTML = `
      <main>
        <article data-message-author-role="user">Please compare</article>
        <article data-message-author-role="assistant" data-message-id="streaming">First token</article>
      </main>
    `;
    const found = findFirstAfterUserTurn({
      root: document.body,
      userSelectors: ['[data-message-author-role="user"]'],
      assistantSelectors: ['[data-message-author-role="assistant"]'],
      injectedPrompt: 'Please compare',
      assistantSignaturesBeforeSubmit: new Set<string>(),
    });

    expect(found?.getAttribute('data-message-id')).toBe('streaming');
  });
});
