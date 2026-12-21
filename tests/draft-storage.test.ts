import { afterEach, expect, it, vi } from 'vitest';
import {
  clearPageDrafts,
  createDraftStorage,
} from '../src/client/editor/draft-storage';
import type { Page } from '../src/server/pages';

const page: Page = {
  id: 'a',
  spaceId: 'space',
  parentId: null,
  title: 'Title',
  content: 'Original',
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  sourceThreadId: null,
};
const draft = {
  title: '旅行',
  content: '# Notes\n\nCafé 🌍\n',
  parentId: 'parent',
};
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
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
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('round-trips all draft fields and the base revision, scoped by page, Space, and tab', () => {
  const storage = memoryStorage();
  const recovery = createDraftStorage(storage);
  recovery.write(page, draft);
  expect(createDraftStorage(storage).read(page)).toMatchObject({
    version: 1,
    revision: 1,
    draft,
  });
  expect(recovery.read({ ...page, id: 'b' })).toBeUndefined();
  expect(recovery.read({ ...page, spaceId: 'other' })).toBeUndefined();
  expect(createDraftStorage(memoryStorage()).read(page)).toBeUndefined();
  recovery.remove({ ...page, id: 'b' });
  expect(recovery.read(page)?.draft).toEqual(draft);
  recovery.remove(page);
  expect(recovery.read(page)).toBeUndefined();
});

it.each([
  '{broken',
  JSON.stringify({ version: 2 }),
  JSON.stringify({
    version: 1,
    revision: 1,
    updatedAt: Date.now(),
    draft: { ...draft, parentId: 42 },
  }),
])(
  'ignores and prunes malformed records without touching other storage: %s',
  (bad) => {
    const storage = memoryStorage();
    const recovery = createDraftStorage(storage);
    recovery.write(page, draft);
    const key = storage.key(0)!;
    storage.setItem(key, bad);
    storage.setItem('unrelated', 'keep');
    expect(recovery.read(page)).toBeUndefined();
    expect(storage.getItem(key)).toBeNull();
    expect(storage.getItem('unrelated')).toBe('keep');
  },
);

it('expires old drafts and ignores future timestamps', () => {
  vi.useFakeTimers();
  const storage = memoryStorage();
  const recovery = createDraftStorage(storage);
  recovery.write(page, draft);
  vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
  expect(recovery.read(page)).toBeUndefined();
  recovery.write(page, draft);
  vi.setSystemTime(Date.now() - 120_000);
  expect(recovery.read(page)).toBeUndefined();
});

it('bounds draft count without evicting another unsaved page, and permits updating at capacity', () => {
  const recovery = createDraftStorage(memoryStorage());
  for (let i = 0; i < 20; i++)
    recovery.write({ ...page, id: String(i) }, draft);
  expect(() => recovery.write(page, draft)).toThrow('full');
  recovery.write({ ...page, id: '0' }, { ...draft, title: 'Updated' });
  expect(recovery.read({ ...page, id: '0' })?.draft.title).toBe('Updated');
  expect(recovery.read({ ...page, id: '19' })?.draft).toEqual(draft);
});

it('bounds combined size and rejects oversized drafts without replacing the last recoverable copy', () => {
  const recovery = createDraftStorage(memoryStorage());
  recovery.write(page, draft);
  expect(() =>
    recovery.write(page, { ...draft, content: 'x'.repeat(100001) }),
  ).toThrow();
  expect(recovery.read(page)?.draft).toEqual(draft);
  const large = { ...draft, content: '\u0000'.repeat(100000) };
  recovery.write(page, large);
  expect(() => recovery.write({ ...page, id: 'b' }, large)).toThrow('full');
  expect(recovery.read(page)?.draft).toEqual(large);
});

it('reports blocked storage and quota errors without losing previous records', () => {
  const storage = memoryStorage();
  const recovery = createDraftStorage(storage);
  recovery.write(page, draft);
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('QuotaExceededError');
  });
  expect(() => recovery.write(page, { ...draft, content: 'New' })).toThrow(
    'Quota',
  );
  expect(recovery.read(page)?.draft).toEqual(draft);
  vi.spyOn(storage, 'getItem').mockImplementation(() => {
    throw new Error('SecurityError');
  });
  expect(() => createDraftStorage(storage).read(page)).toThrow('unavailable');
});

it('clears drafts on credential changes and fences controllers created before the change', () => {
  const storage = memoryStorage();
  vi.stubGlobal('sessionStorage', storage);
  const old = createDraftStorage();
  old.write(page, draft);
  storage.setItem('unrelated', 'keep');
  clearPageDrafts();
  expect(createDraftStorage().read(page)).toBeUndefined();
  expect(() => old.write(page, draft)).toThrow('session changed');
  expect(storage.getItem('unrelated')).toBe('keep');
});

it('isolates old records even when removing them fails', () => {
  const storage = memoryStorage();
  vi.stubGlobal('sessionStorage', storage);
  const old = createDraftStorage();
  old.write(page, draft);
  vi.spyOn(storage, 'removeItem').mockImplementation(() => {
    throw new Error('Unavailable');
  });
  clearPageDrafts();
  expect(createDraftStorage().read(page)).toBeUndefined();
  expect(() => old.write(page, draft)).toThrow();
});

it('still removes drafts when there is no room for a new session scope', () => {
  const storage = memoryStorage();
  vi.stubGlobal('sessionStorage', storage);
  const old = createDraftStorage();
  old.write(page, draft);
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Quota');
  });
  clearPageDrafts();
  expect(createDraftStorage().read(page)).toBeUndefined();
  expect(() => old.write(page, draft)).toThrow('session changed');
});

it('preserves drafts for the same token and clears them on token replacement or sign-out', async () => {
  vi.resetModules();
  const storage = memoryStorage();
  storage.setItem('opendots-token', 'original-secret');
  vi.stubGlobal('sessionStorage', storage);
  const { setToken } = await import('../src/client/api');
  const { createDraftStorage: createStorage } =
    await import('../src/client/editor/draft-storage');
  const old = createStorage();
  old.write(page, draft);
  setToken('original-secret');
  expect(old.read(page)?.draft).toEqual(draft);
  expect(storage.getItem(storage.key(1)!)).not.toContain('original-secret');
  setToken('new-secret');
  expect(createStorage().read(page)).toBeUndefined();
  expect(() => old.write(page, draft)).toThrow();
  createStorage().write(page, draft);
  setToken('');
  expect(createStorage().read(page)).toBeUndefined();
  expect(storage.getItem('opendots-token')).toBeNull();
});
