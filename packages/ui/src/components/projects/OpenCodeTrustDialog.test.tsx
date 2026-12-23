import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { I18nProvider } from '@/lib/i18n';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from '@/lib/runtime-url';
import {
  getOpenCodeTrustSnapshot,
  isOpenCodeTrustPaused,
  requestOpenCodeTrust,
  settleOpenCodeTrust,
  subscribeOpenCodeTrust,
} from '@/lib/opencodeTrust';
import { useUIStore } from '@/stores/useUIStore';

const previousResolver = getRuntimeUrlResolver();
const directory = '/repo/always-confirm';
const ALWAYS_CONFIRM_LABEL = 'Always confirm, YOLO';

const assessment = (trusted: boolean) => Response.json({
  directory,
  trusted,
  fingerprint: 'fp-1',
  items: [{ kind: 'plugin', source: '.opencode/plugins/probe.js', name: '', detail: '' }],
});

const nextPrompt = () => new Promise<NonNullable<ReturnType<typeof getOpenCodeTrustSnapshot>>>((resolve) => {
  const current = getOpenCodeTrustSnapshot();
  if (current) return resolve(current);
  const unsubscribe = subscribeOpenCodeTrust(() => {
    const request = getOpenCodeTrustSnapshot();
    if (!request) return;
    unsubscribe();
    resolve(request);
  });
});

let testWindow: Window;
let root: Root;
let host: HTMLDivElement;
let previousGlobals: Map<string, PropertyDescriptor | undefined>;
let fetchSpy: ReturnType<typeof spyOn>;
let calls: string[] = [];

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  configureRuntimeUrlResolver({ apiBaseUrl: 'https://trust.test' });
  useUIStore.setState({ openCodeTrustAlwaysConfirm: false });
  testWindow = new Window({ url: 'http://localhost' });
  testWindow.setTimeout = globalThis.setTimeout;
  testWindow.clearTimeout = globalThis.clearTimeout;
  previousGlobals = new Map(
    ['window', 'document', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']
      .map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  Object.assign(globalThis, {
    window: testWindow,
    document: testWindow.document,
    Event: testWindow.Event,
    CustomEvent: testWindow.CustomEvent,
    KeyboardEvent: testWindow.KeyboardEvent,
    MouseEvent: testWindow.MouseEvent,
    PointerEvent: testWindow.PointerEvent,
    FocusEvent: testWindow.FocusEvent,
    HTMLButtonElement: testWindow.HTMLButtonElement,
    navigator: testWindow.navigator,
    HTMLElement: testWindow.HTMLElement,
    HTMLInputElement: testWindow.HTMLInputElement,
    Element: testWindow.Element,
    Node: testWindow.Node,
    getComputedStyle: testWindow.getComputedStyle.bind(testWindow),
    requestAnimationFrame: testWindow.requestAnimationFrame.bind(testWindow),
    cancelAnimationFrame: testWindow.cancelAnimationFrame.bind(testWindow),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  testWindow.focus = () => undefined;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  if (getOpenCodeTrustSnapshot()) await settleOpenCodeTrust('skip');
  fetchSpy?.mockRestore();
  useUIStore.setState({ openCodeTrustAlwaysConfirm: false });
  testWindow.close();
  jest.useRealTimers();
  setRuntimeUrlResolver(previousResolver);
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const mockTrustFetch = ({ failPost = false } = {}) => {
  let trustedNow = false;
  calls = [];
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : new Request(input.toString(), init);
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.pathname}`);
    if (url.pathname === '/api/opencode/trust') {
      if (request.method === 'POST') {
        if (failPost) return Response.json({ error: 'failed' }, { status: 500 });
        trustedNow = true;
        return assessment(true);
      }
      return assessment(trustedNow);
    }
    return trustedNow ? Response.json({ data: [] }) : Response.json(
      { error: 'paused', code: 'opencode_trust_required', directory },
      { status: 403 },
    );
  });
};

const openDialog = async () => {
  mockTrustFetch();
  const pending = requestOpenCodeTrust(directory, { deliberate: true });
  await nextPrompt();
  const { OpenCodeTrustDialog } = await import('./OpenCodeTrustDialog');
  await act(async () => root.render(<I18nProvider><OpenCodeTrustDialog /></I18nProvider>));
  await flush();
  return { pending };
};

const buttonWithText = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes(text));
const alwaysConfirmCheckbox = () => document.querySelector<HTMLElement>(`[role="checkbox"][aria-label="${ALWAYS_CONFIRM_LABEL}"]`);
const clickAlwaysConfirmCheckbox = () => {
  const checkbox = alwaysConfirmCheckbox();
  const input = checkbox?.parentElement?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  input?.click();
};

test('shows the Always confirm, YOLO checkbox and persists it only after Trust and open', async () => {
  const { pending } = await openDialog();
  const checkbox = alwaysConfirmCheckbox();
  expect(checkbox).not.toBeNull();
  expect(document.body.textContent).toContain(ALWAYS_CONFIRM_LABEL);
  expect(useUIStore.getState().openCodeTrustAlwaysConfirm).toBe(false);

  await act(async () => {
    clickAlwaysConfirmCheckbox();
    jest.advanceTimersByTime(100);
  });
  expect(useUIStore.getState().openCodeTrustAlwaysConfirm).toBe(false);

  const confirm = buttonWithText('Trust and open');
  expect(confirm).toBeDefined();
  await act(async () => {
    confirm?.click();
    await pending;
  });
  expect(useUIStore.getState().openCodeTrustAlwaysConfirm).toBe(true);
  expect(getOpenCodeTrustSnapshot()).toBeNull();
});

test('does not persist the checkbox when Not this time is clicked', async () => {
  const { pending } = await openDialog();
  await act(async () => {
    clickAlwaysConfirmCheckbox();
    jest.advanceTimersByTime(100);
  });
  const reject = buttonWithText('Not this time');
  expect(reject).toBeDefined();
  await act(async () => {
    reject?.click();
    await pending;
  });
  expect(useUIStore.getState().openCodeTrustAlwaysConfirm).toBe(false);
  expect(getOpenCodeTrustSnapshot()).toBeNull();
  expect(isOpenCodeTrustPaused(directory)).toBe(true);
});

test('auto-confirms a later confirmation without showing the dialog when the preference is on', async () => {
  useUIStore.setState({ openCodeTrustAlwaysConfirm: true });
  mockTrustFetch();
  let prompted = 0;
  const unsubscribe = subscribeOpenCodeTrust(() => {
    if (getOpenCodeTrustSnapshot()) prompted += 1;
  });
  try {
    const trusted = await requestOpenCodeTrust(directory, { deliberate: true });
    expect(trusted).toBe(true);
    expect(prompted).toBe(0);
    expect(getOpenCodeTrustSnapshot()).toBeNull();
    expect(calls).toEqual(['GET /api/opencode/trust', 'GET /api/opencode/trust', 'POST /api/opencode/trust']);
  } finally {
    unsubscribe();
  }
});

test('falls back to the dialog when auto-confirm cannot save trust', async () => {
  useUIStore.setState({ openCodeTrustAlwaysConfirm: true });
  mockTrustFetch({ failPost: true });
  const pending = requestOpenCodeTrust(directory, { deliberate: true });
  await nextPrompt();
  expect(getOpenCodeTrustSnapshot()).not.toBeNull();
  expect(calls).toEqual(['GET /api/opencode/trust', 'GET /api/opencode/trust', 'POST /api/opencode/trust']);
  await act(async () => {
    await settleOpenCodeTrust('skip');
    await pending;
  });
  expect(getOpenCodeTrustSnapshot()).toBeNull();
});
