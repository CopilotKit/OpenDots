import { createElement, StrictMode } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDraftStorage } from '../src/client/editor/draft-storage';
const api = vi.hoisted(() => vi.fn());
const menu = vi.hoisted(() => ({
  items: [] as { label: string; action: () => unknown }[],
}));
vi.mock('../src/client/api', () => ({ api }));
vi.mock('../src/client/editor/DocumentMenu', () => ({
  DocumentMenu: ({ items }: { items: typeof menu.items }) => {
    menu.items = items;
    return null;
  },
}));
vi.mock('../src/client/editor/RichEditor', () => ({ default: () => null }));
vi.mock('../src/client/Chat', () => ({ Chat: () => null }));
import { PageDocument } from '../src/client/PageDocument';

const page = {
  id: 'a',
  spaceId: 'space',
  parentId: null,
  title: 'Saved title',
  content: 'Saved text',
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  sourceThreadId: null,
};
const draft = {
  title: 'Recovered title',
  content: 'Unsaved text 🌍',
  parentId: null,
};
const props = () => ({
  page,
  pages: [page],
  workspace: {
    spaces: [],
    dots: [
      {
        id: 'dot',
        spaceId: page.spaceId,
        spaceIds: [page.spaceId],
        name: 'Specialist',
        instructions: '',
        researchAllowed: false,
        memoryAllowed: false,
        appsAllowed: false,
        composioToolkits: [],
        createdAt: 0,
      },
    ],
    conversations: [],
    setup: {
      intelligence: true,
      model: true,
      browser: false,
      voice: false,
      composio: false,
      slack: '',
      missing: [],
    },
    calls: [],
  },
  paused: false,
  onHome: vi.fn(),
  onOutline: vi.fn(),
  onSubpage: vi.fn(),
  onDirty: vi.fn(),
  onSaved: vi.fn(),
  onRefresh: vi.fn(),
  onDeleted: vi.fn(),
  onSchedule: vi.fn(),
  onThread: vi.fn(),
  onSettings: vi.fn(),
  onCreateDot: vi.fn(),
});
let root: ReturnType<typeof create> | undefined;
let storage: Storage;
const button = (label: string) =>
  root!.root
    .findAllByType('button')
    .find((node) => node.children.includes(label))!;
beforeEach(() => {
  vi.useFakeTimers();
  api.mockReset();
  const values = new Map<string, string>();
  storage = {
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    confirm: vi.fn(() => true),
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function mount(p = props()) {
  await act(async () => {
    root = create(
      createElement(StrictMode, null, createElement(PageDocument, p)),
    );
  });
  return p;
}

it('recovers after a StrictMode unmount/remount and requires the recovery button to save', async () => {
  await mount();
  await act(async () => {
    root!.root
      .findByProps({ 'aria-label': 'Page title' })
      .props.onChange({ target: { value: draft.title } });
  });
  expect(createDraftStorage().read(page)?.draft.title).toBe(draft.title);
  await act(async () => {
    root!.unmount();
  });
  const p = await mount();
  expect(
    root!.root.findByProps({ 'aria-label': 'Page title' }).props.value,
  ).toBe(draft.title);
  expect(button('Save recovered draft')).toBeDefined();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(api).not.toHaveBeenCalled();
  api.mockResolvedValue({ ...page, title: draft.title, revision: 2 });
  await act(async () => {
    button('Save recovered draft').props.onClick();
  });
  expect(api.mock.calls[0]).toEqual([
    '/spaces/space/pages/a',
    'PATCH',
    {
      title: draft.title,
      content: page.content,
      parentId: null,
      expectedRevision: 1,
    },
    expect.any(AbortSignal),
  ]);
  expect(p.onSaved).toHaveBeenCalledWith({
    ...page,
    title: draft.title,
    revision: 2,
  });
  expect(createDraftStorage().read(page)).toBeUndefined();
  expect(button('Save recovered draft')).toBeUndefined();
});

it('keeps recovery after cancelling discard or a failed latest-page fetch, and clears it on confirmed discard', async () => {
  createDraftStorage().write(page, draft);
  await mount();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await act(async () => {
    button('Discard recovered draft').props.onClick();
  });
  expect(api).not.toHaveBeenCalled();
  api.mockRejectedValueOnce(new Error('Offline'));
  await act(async () => {
    button('Discard recovered draft').props.onClick();
  });
  expect(createDraftStorage().read(page)?.draft).toEqual(draft);
  api.mockResolvedValueOnce(page);
  await act(async () => {
    button('Discard recovered draft').props.onClick();
  });
  expect(
    root!.root.findByProps({ 'aria-label': 'Page title' }).props.value,
  ).toBe(page.title);
  expect(createDraftStorage().read(page)).toBeUndefined();
});

it('does not discard edits made while the latest-page request is pending', async () => {
  createDraftStorage().write(page, draft);
  await mount();
  let finish!: (value: typeof page) => void;
  api.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => {
    button('Discard recovered draft').props.onClick();
  });
  await act(async () => {
    root!.root
      .findByProps({ 'aria-label': 'Page title' })
      .props.onChange({ target: { value: 'Typed while loading' } });
    finish(page);
  });
  expect(createDraftStorage().read(page)?.draft.title).toBe(
    'Typed while loading',
  );
  expect(button('Discard recovered draft')).toBeDefined();
});

it('offers download and latest-page actions for a recovered revision conflict without offering a stale save', async () => {
  createDraftStorage().write(page, draft);
  await mount({
    ...props(),
    page: { ...page, revision: 2, content: 'Remote edit' },
  });
  expect(button('Save recovered draft')).toBeUndefined();
  expect(button('Download draft')).toBeDefined();
  expect(button('Load latest')).toBeDefined();
  await act(async () => {
    menu.items.find((item) => item.label.startsWith('Save now'))!.action();
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(api).not.toHaveBeenCalled();
  expect(createDraftStorage().read(page)?.draft).toEqual(draft);
});

it('clears recovery only after a successful page deletion', async () => {
  createDraftStorage().write(page, draft);
  const p = await mount();
  api.mockRejectedValueOnce(new Error('Offline'));
  await act(async () => {
    await menu.items.find((item) => item.label === 'Delete page')!.action();
  });
  expect(createDraftStorage().read(page)?.draft).toEqual(draft);
  expect(p.onDeleted).not.toHaveBeenCalled();
  api.mockResolvedValueOnce({ ok: true });
  await act(async () => {
    await menu.items.find((item) => item.label === 'Delete page')!.action();
  });
  expect(createDraftStorage().read(page)).toBeUndefined();
  expect(p.onDeleted).toHaveBeenCalledWith(page.id);
});

it('shows an accessible download warning while keeping edits when storage is full', async () => {
  await mount();
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Quota');
  });
  await act(async () => {
    root!.root
      .findByProps({ 'aria-label': 'Page title' })
      .props.onChange({ target: { value: 'Keep me' } });
  });
  const alert = root!.root.findByProps({ role: 'alert' });
  expect(alert.findByType('p').children.join('')).toContain(
    'Draft recovery is unavailable',
  );
  expect(button('Download draft')).toBeDefined();
  expect(
    root!.root.findByProps({ 'aria-label': 'Page title' }).props.value,
  ).toBe('Keep me');
});

const conversation = {
  id: 'thread',
  dotId: 'dot',
  ownerId: 'owner',
  title: 'Page conversation',
  createdAt: 0,
};
const pagePath = '/spaces/space/pages/a';
const chatPath = pagePath + '/conversation';
const submitChat = async () => {
  await act(async () => {
    root!.root.findByProps({ id: 'page-prompt' }).props.onChange({
      target: { value: 'What is this page about?' },
    });
  });
  await act(async () => {
    root!.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
  });
};
const mockSaveAndChat = () => {
  api.mockImplementation(async (path, method, patch) => {
    if (path === pagePath && method === 'PATCH')
      return {
        ...page,
        title: patch.title,
        content: patch.content,
        parentId: patch.parentId,
        revision: 2,
      };
    if (path === chatPath && method === 'POST') return conversation;
    throw new Error('Unexpected request');
  });
};

it('blocks page chat with an unresolved recovered draft until explicit save', async () => {
  createDraftStorage().write(page, draft);
  await mount();
  mockSaveAndChat();
  await submitChat();
  expect(api).not.toHaveBeenCalled();
  expect(createDraftStorage().read(page)?.draft).toEqual(draft);
  expect(button('Save recovered draft')).toBeDefined();
  expect(
    root!.root
      .findAllByProps({ role: 'alert' })
      .some((node) =>
        node.children.includes(
          'Save or resolve your document changes before starting page chat.',
        ),
      ),
  ).toBe(true);
  expect(root!.root.findByProps({ id: 'page-prompt' }).props.value).toBe(
    'What is this page about?',
  );

  await act(async () => {
    button('Save recovered draft').props.onClick();
  });
  expect(api.mock.calls).toEqual([
    [
      pagePath,
      'PATCH',
      { ...draft, expectedRevision: 1 },
      expect.any(AbortSignal),
    ],
  ]);
  expect(createDraftStorage().read(page)).toBeUndefined();
  await submitChat();
  expect(api.mock.calls).toEqual([
    [
      pagePath,
      'PATCH',
      { ...draft, expectedRevision: 1 },
      expect.any(AbortSignal),
    ],
    [chatPath, 'POST', { dotId: 'dot' }],
  ]);
});

it('keeps page chat blocked after cancelled discard and opens it after confirmed discard without saving', async () => {
  createDraftStorage().write(page, draft);
  await mount();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await act(async () => {
    button('Discard recovered draft').props.onClick();
  });
  await submitChat();
  expect(api).not.toHaveBeenCalled();
  expect(createDraftStorage().read(page)?.draft).toEqual(draft);

  api.mockResolvedValueOnce(page);
  await act(async () => {
    button('Discard recovered draft').props.onClick();
  });
  expect(createDraftStorage().read(page)).toBeUndefined();
  api.mockResolvedValueOnce(conversation);
  await submitChat();
  expect(api.mock.calls).toEqual([
    [pagePath],
    [chatPath, 'POST', { dotId: 'dot' }],
  ]);
});

it('does not save or open page chat while a recovered revision conflict is unresolved', async () => {
  createDraftStorage().write(page, draft);
  await mount({
    ...props(),
    page: { ...page, revision: 2, content: 'Remote edit' },
  });
  await submitChat();
  expect(api).not.toHaveBeenCalled();
  expect(createDraftStorage().read(page)?.draft).toEqual(draft);
  expect(button('Load latest')).toBeDefined();
});

it('flushes ordinary unsaved edits before opening page chat', async () => {
  await mount();
  mockSaveAndChat();
  await act(async () => {
    root!.root.findByProps({ 'aria-label': 'Page title' }).props.onChange({
      target: { value: 'New title' },
    });
  });
  await submitChat();
  expect(api.mock.calls).toEqual([
    [
      pagePath,
      'PATCH',
      {
        title: 'New title',
        content: page.content,
        parentId: null,
        expectedRevision: 1,
      },
      expect.any(AbortSignal),
    ],
    [chatPath, 'POST', { dotId: 'dot' }],
  ]);
});

it('still retries a failed ordinary save before opening page chat', async () => {
  await mount();
  api.mockRejectedValueOnce(new Error('Offline'));
  await act(async () => {
    root!.root.findByProps({ 'aria-label': 'Page title' }).props.onChange({
      target: { value: 'New title' },
    });
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(button('Retry save')).toBeDefined();
  expect(api.mock.calls).toHaveLength(1);
  mockSaveAndChat();
  await submitChat();
  expect(api.mock.calls).toEqual([
    [
      pagePath,
      'PATCH',
      {
        title: 'New title',
        content: page.content,
        parentId: null,
        expectedRevision: 1,
      },
      expect.any(AbortSignal),
    ],
    [
      pagePath,
      'PATCH',
      {
        title: 'New title',
        content: page.content,
        parentId: null,
        expectedRevision: 1,
      },
      expect.any(AbortSignal),
    ],
    [chatPath, 'POST', { dotId: 'dot' }],
  ]);
});
