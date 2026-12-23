import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';

import { installDom } from '@/components/chat/engine/native/testing/dom';

const OLD_SERVER = 'https://old-server.test';
const CHAT_RECT = {
  x: 20, y: 30, left: 20, top: 30, right: 420, bottom: 130, width: 400, height: 100, toJSON: () => ({}),
} as DOMRect;

let trustWrites: string[] = [];
let saveAnswer: () => Promise<Response>;
let root: Root;
let chatHost: HTMLElement;
let chatInput: HTMLElement;

const assessment = (directory: string, trusted: boolean) => Response.json({
  directory,
  trusted,
  fingerprint: 'fp-1',
  items: [{ kind: 'plugin', source: '.opencode/plugins/probe.js', name: '', detail: '' }],
});

const dom = installDom(async (input: Request | string | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.pathname !== '/api/opencode/trust') return Response.json({});
  if (request.method === 'POST') {
    trustWrites.push(url.origin);
    return saveAnswer();
  }
  return assessment(url.searchParams.get('directory') ?? '', false);
});
// React DOM and the trust module read the window when imported, so the DOM goes in first.
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
const { getRuntimeUrlResolver, setRuntimeUrlResolver } = await import('@/lib/runtime-url');
const {
  getOpenCodeTrustSnapshot, isOpenCodeTrustPaused, requestOpenCodeTrust, settleOpenCodeTrust, subscribeOpenCodeTrust,
} = await import('@/lib/opencodeTrust');
const { OpenCodeTrustDialog } = await import('./OpenCodeTrustDialog');

const previousResolver = getRuntimeUrlResolver();
const previousRuntime = { apiBaseUrl: getRuntimeApiBaseUrl(), runtimeKey: getRuntimeKey() };

const nextPrompt = () => new Promise<void>((resolve) => {
  if (getOpenCodeTrustSnapshot()) { resolve(); return; }
  const unsubscribe = subscribeOpenCodeTrust(() => {
    if (!getOpenCodeTrustSnapshot()) return;
    unsubscribe();
    resolve();
  });
});

const openPrompt = async (directory: string) => {
  const pending = requestOpenCodeTrust(directory, { deliberate: true });
  await act(nextPrompt);
  const prompt = getOpenCodeTrustSnapshot();
  if (!prompt) throw new Error('The trust prompt did not open');
  return { pending, prompt };
};

const element = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Missing ${selector}`);
  return found;
};

const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
};

const switchTo = (apiBaseUrl: string) => act(async () => switchRuntimeEndpoint({ apiBaseUrl, runtimeKey: apiBaseUrl }));

const press = (target: HTMLElement, { clientX = 0, clientY = 0 } = {}) => act(async () => {
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    const EventType = type.startsWith('pointer') ? PointerEvent : MouseEvent;
    target.dispatchEvent(new EventType(type, {
      bubbles: true, cancelable: true, button: 0, detail: type === 'click' ? 1 : 0, clientX, clientY,
    }));
  }
});

const typeInto = (target: HTMLElement, text: string) => act(async () => {
  for (const character of text) {
    for (const type of ['keydown', 'keypress', 'input', 'keyup']) {
      target.dispatchEvent(new KeyboardEvent(type, { key: character, bubbles: true, cancelable: true }));
    }
  }
});

const pressKey = (target: HTMLElement, key: string) => act(async () => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
});

const expectPromptOpen = (
  prompt: NonNullable<ReturnType<typeof getOpenCodeTrustSnapshot>>,
  directory: string,
) => {
  expect(getOpenCodeTrustSnapshot()).toBe(prompt);
  expect(document.querySelector('[data-slot="dialog-content"]')).not.toBeNull();
  expect(isOpenCodeTrustPaused(directory)).toBe(false);
  expect(trustWrites).toEqual([]);
};

beforeEach(async () => {
  trustWrites = [];
  saveAnswer = async () => assessment('', true);
  await switchTo(OLD_SERVER);
  chatHost = document.createElement('div');
  chatHost.setAttribute('data-chat-input', 'true');
  chatHost.innerHTML = '<div class="cm-editor"><div class="cm-content" contenteditable="true" role="textbox" aria-label="Message input"></div></div>';
  Object.defineProperty(chatHost, 'getBoundingClientRect', { configurable: true, value: () => CHAT_RECT });
  document.body.append(chatHost);
  chatInput = chatHost.querySelector('.cm-content') as HTMLElement;
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<I18nProvider><OpenCodeTrustDialog /></I18nProvider>));
});

afterEach(async () => {
  if (getOpenCodeTrustSnapshot()) {
    await act(async () => { await settleOpenCodeTrust('skip'); });
  }
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

afterAll(async () => {
  switchRuntimeEndpoint(previousRuntime);
  setRuntimeUrlResolver(previousResolver);
  await dom.restore();
});

test('typing in the chat textbox without a pointer event leaves the prompt open and unsettled', async () => {
  const directory = '/repo/typing-without-click';
  const { pending, prompt } = await openPrompt(directory);
  let settled = false;
  void pending.then(() => { settled = true; });

  await act(async () => chatInput.focus());
  expect(document.activeElement).toBe(chatInput);
  await typeInto(chatInput, 'hello world');

  expect(settled).toBe(false);
  expectPromptOpen(prompt, directory);
});

test('a pointer click on the chat textbox followed by typing leaves the prompt open and unsettled', async () => {
  const directory = '/repo/typing-after-click';
  const { pending, prompt } = await openPrompt(directory);
  let settled = false;
  void pending.then(() => { settled = true; });

  await press(chatInput, { clientX: 200, clientY: 80 });
  expectPromptOpen(prompt, directory);
  await act(async () => chatInput.focus());
  await typeInto(chatInput, 'hello world');

  expect(settled).toBe(false);
  expectPromptOpen(prompt, directory);
});

test('a pointer click aimed at the chat textbox through the modal backdrop followed by typing leaves the prompt open', async () => {
  const directory = '/repo/typing-after-backdrop-click';
  const { pending, prompt } = await openPrompt(directory);
  let settled = false;
  void pending.then(() => { settled = true; });

  await press(element('[data-slot="dialog-overlay"]'), { clientX: 200, clientY: 80 });
  expectPromptOpen(prompt, directory);
  await act(async () => chatInput.focus());
  await typeInto(chatInput, 'hello world');

  expect(settled).toBe(false);
  expectPromptOpen(prompt, directory);
});

test('Escape while focus is in the chat textbox leaves the prompt open', async () => {
  const directory = '/repo/escape-in-chat';
  const { prompt } = await openPrompt(directory);
  await act(async () => chatInput.focus());

  await pressKey(chatInput, 'Escape');

  expectPromptOpen(prompt, directory);
});

test('the prompt opens without focusing the reject button, so typing Space or Enter cannot reject it', async () => {
  const directory = '/repo/no-autofocus';
  const { prompt } = await openPrompt(directory);
  const reject = button('Not this time');

  expect(document.activeElement === reject).toBe(false);
  const active = document.activeElement as HTMLElement;
  await typeInto(active, 'hello ');
  await pressKey(active, 'Enter');

  expectPromptOpen(prompt, directory);
});

test('a click outside the chat textbox still dismisses the prompt', async () => {
  const directory = '/repo/outside-chat';
  const { pending } = await openPrompt(directory);

  await press(element('[data-slot="dialog-overlay"]'), { clientX: 900, clientY: 600 });

  expect(await pending).toBe(false);
  expect(getOpenCodeTrustSnapshot()).toBeNull();
  expect(isOpenCodeTrustPaused(directory)).toBe(true);
  expect(trustWrites).toEqual([]);
});

test('the dialog keeps its close button and dismisses when it is pressed', async () => {
  const directory = '/repo/close-button';
  const { pending, prompt } = await openPrompt(directory);

  expect(getOpenCodeTrustSnapshot()).toBe(prompt);
  await press(element('[data-slot="dialog-close"]'));

  expect(await pending).toBe(false);
  expect(getOpenCodeTrustSnapshot()).toBeNull();
  expect(isOpenCodeTrustPaused(directory)).toBe(true);
});

test('Not this time rejects the request and pauses the folder', async () => {
  const directory = '/repo/refused';
  const { pending } = await openPrompt(directory);

  await act(async () => button('Not this time').click());

  expect(await pending).toBe(false);
  expect(getOpenCodeTrustSnapshot()).toBeNull();
  expect(isOpenCodeTrustPaused(directory)).toBe(true);
  expect(trustWrites).toEqual([]);
});

test('Trust and open confirms the request and saves the folder', async () => {
  const directory = '/repo/trusted';
  const { pending } = await openPrompt(directory);

  await act(async () => button('Trust and open').click());

  expect(await pending).toBe(true);
  expect(getOpenCodeTrustSnapshot()).toBeNull();
  expect(isOpenCodeTrustPaused(directory)).toBe(false);
  expect(trustWrites).toEqual([OLD_SERVER]);
});
