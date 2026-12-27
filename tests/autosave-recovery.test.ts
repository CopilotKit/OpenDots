import { afterEach, expect, it, vi } from 'vitest';
import { PageAutosave, type SavePage } from '../src/client/editor/autosave';
import { createDraftStorage } from '../src/client/editor/draft-storage';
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
function recoveryStore() {
  const values = new Map<string, string>();
  return createDraftStorage({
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
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
afterEach(() => vi.useRealTimers());

it('journals before the debounce and restores after unmount without automatically saving', async () => {
  vi.useFakeTimers();
  const recovery = recoveryStore();
  const save = vi.fn<SavePage>(async (_id, patch) => ({
    ...page,
    ...patch,
    revision: 2,
  }));
  const first = new PageAutosave(save, recovery);
  first.receive(page);
  first.edit({ title: 'New title', content: 'Keep 🌍\n', parentId: 'parent' });
  expect(recovery.read(page)?.draft).toEqual({
    title: 'New title',
    content: 'Keep 🌍\n',
    parentId: 'parent',
  });
  first.dispose();
  const restored = new PageAutosave(save, recovery);
  restored.receive(page);
  restored.edit({ content: 'Reviewed' });
  await vi.advanceTimersByTimeAsync(2000);
  expect(restored.getSnapshot().status).toBe('recovered');
  expect(await restored.flush()).toBe(false);
  expect(save).not.toHaveBeenCalled();
  expect(await restored.flush(true)).toBe(true);
  expect(save.mock.calls[0][1]).toEqual({
    title: 'New title',
    content: 'Reviewed',
    parentId: 'parent',
    expectedRevision: 1,
  });
  expect(recovery.read(page)).toBeUndefined();
  restored.dispose();
});

it('keeps a draft on revision conflict and never sends a stale write, even with explicit save', async () => {
  const recovery = recoveryStore();
  recovery.write(page, { ...page, content: 'My work' });
  const save = vi.fn();
  const restored = new PageAutosave(save, recovery);
  restored.receive({ ...page, content: 'Someone else', revision: 2 });
  expect(restored.getSnapshot()).toMatchObject({
    status: 'conflict',
    draft: { content: 'My work' },
    page: { revision: 1 },
    remote: { revision: 2 },
  });
  expect(await restored.flush(true)).toBe(false);
  expect(save).not.toHaveBeenCalled();
  expect(recovery.read(page)?.draft.content).toBe('My work');
  restored.useLatest();
  expect(restored.getSnapshot()).toMatchObject({
    status: 'saved',
    draft: { content: 'Someone else' },
  });
  expect(recovery.read(page)).toBeUndefined();
  restored.dispose();
});

it('recognizes a newer saved revision that already contains the recovered draft', () => {
  const recovery = recoveryStore();
  recovery.write(page, {
    title: 'Title',
    content: 'Committed',
    parentId: null,
  });
  const restored = new PageAutosave(vi.fn(), recovery);
  restored.receive({ ...page, content: 'Committed', revision: 2 });
  expect(restored.getSnapshot().status).toBe('saved');
  expect(restored.dirty).toBe(false);
  expect(recovery.read(page)).toBeUndefined();
});

it('advances the stored base revision while retaining typing made during the in-flight save', async () => {
  vi.useFakeTimers();
  const recovery = recoveryStore();
  const first = deferred<Page>();
  const second = deferred<Page>();
  const save = vi
    .fn<SavePage>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const autosave = new PageAutosave(save, recovery);
  autosave.receive(page);
  autosave.edit({ content: 'First' });
  await vi.advanceTimersByTimeAsync(800);
  autosave.edit({ content: 'Second' });
  first.resolve({ ...page, content: 'First', revision: 2 });
  await vi.advanceTimersByTimeAsync(0);
  expect(recovery.read(page)).toMatchObject({
    revision: 2,
    draft: { content: 'Second' },
  });
  second.reject(new Error('Offline'));
  await vi.advanceTimersByTimeAsync(0);
  autosave.dispose();
  const restored = new PageAutosave(save, recovery);
  restored.receive({ ...page, content: 'First', revision: 2 });
  expect(restored.getSnapshot()).toMatchObject({
    status: 'recovered',
    draft: { content: 'Second' },
  });
  restored.dispose();
});

it('preserves a revert to the old content after a timed-out save and explicitly fences its retry', async () => {
  vi.useFakeTimers();
  const recovery = recoveryStore();
  const first = new PageAutosave(() => new Promise(() => {}), recovery);
  first.receive(page);
  first.edit({ content: 'Temporary' });
  await vi.advanceTimersByTimeAsync(800);
  first.edit({ content: 'Original' });
  await vi.advanceTimersByTimeAsync(10000);
  expect(first.getSnapshot().status).toBe('error');
  expect(recovery.read(page)?.draft.content).toBe('Original');
  first.dispose();
  const save = vi.fn<SavePage>(async (_id, patch) => ({
    ...page,
    ...patch,
    revision: 2,
  }));
  const restored = new PageAutosave(save, recovery);
  restored.receive(page);
  expect(restored.getSnapshot().status).toBe('recovered');
  expect(restored.dirty).toBe(true);
  await restored.flush(true);
  expect(save.mock.calls[0][1]).toMatchObject({
    expectedRevision: 1,
    content: 'Original',
  });
  expect(recovery.read(page)).toBeUndefined();
  restored.dispose();
});

it('ignores completion from an unmounted controller instead of deleting the reopened draft', async () => {
  vi.useFakeTimers();
  const recovery = recoveryStore();
  const pending = deferred<Page>();
  const first = new PageAutosave(() => pending.promise, recovery);
  first.receive(page);
  first.edit({ content: 'Old draft' });
  await vi.advanceTimersByTimeAsync(800);
  first.dispose();
  const reopened = new PageAutosave(vi.fn(), recovery);
  reopened.receive(page);
  reopened.edit({ content: 'Reopened draft' });
  pending.resolve({ ...page, content: 'Old draft', revision: 2 });
  await vi.advanceTimersByTimeAsync(0);
  expect(recovery.read(page)?.draft.content).toBe('Reopened draft');
  expect(reopened.getSnapshot().draft?.content).toBe('Reopened draft');
  reopened.dispose();
});

it.each(['abort', 'late success'])(
  'drops a queued explicit save after unmount (%s) and keeps the reopened draft',
  async (completion) => {
    vi.useFakeTimers();
    const recovery = recoveryStore();
    const pending = deferred<Page>();
    const queued = deferred<Page>();
    const save = vi
      .fn<SavePage>()
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(queued.promise);
    const first = new PageAutosave(save, recovery);
    first.receive(page);
    first.edit({ content: 'Old draft' });
    const saving = first.flush(true);
    const waiting = first.flush(true);
    first.dispose();
    expect(save.mock.calls[0][2].aborted).toBe(true);
    if (completion === 'abort') pending.reject(new Error('Aborted'));
    else pending.resolve({ ...page, content: 'Old draft', revision: 2 });
    await vi.advanceTimersByTimeAsync(0);

    const reopened = new PageAutosave(save, recovery);
    reopened.receive(page);
    reopened.edit({ content: 'Reopened draft' });
    // Settle any stale queued request so it cannot hide a storage deletion.
    queued.resolve({ ...page, content: 'Old draft', revision: 2 });
    await vi.advanceTimersByTimeAsync(0);
    const outcomes = await Promise.all([saving, waiting]);
    expect({
      writes: save.mock.calls.length,
      outcomes,
      stored: recovery.read(page)?.draft.content,
      visible: reopened.getSnapshot().draft?.content,
    }).toEqual({
      writes: 1,
      outcomes: [false, false],
      stored: 'Reopened draft',
      visible: 'Reopened draft',
    });
    reopened.dispose();
  },
);

it('allows a queued explicit save to retry a failed request in the same generation', async () => {
  vi.useFakeTimers();
  const recovery = recoveryStore();
  const pending = deferred<Page>();
  const save = vi
    .fn<SavePage>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ ...page, content: 'New draft', revision: 2 });
  const autosave = new PageAutosave(save, recovery);
  autosave.receive(page);
  autosave.edit({ content: 'New draft' });
  const saving = autosave.flush(true);
  const waiting = autosave.flush(true);
  pending.reject(new Error('Offline'));
  expect(await Promise.all([saving, waiting])).toEqual([false, true]);
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][1]).toMatchObject({
    content: 'New draft',
    expectedRevision: 1,
  });
  expect(recovery.read(page)).toBeUndefined();
  autosave.dispose();
});

it('continues editing and saving when recovery storage fails and reports the limitation', async () => {
  vi.useFakeTimers();
  const recovery = recoveryStore();
  vi.spyOn(recovery, 'write').mockImplementation(() => {
    throw new Error('Quota');
  });
  const save = vi.fn<SavePage>(async (_id, patch) => ({
    ...page,
    ...patch,
    revision: 2,
  }));
  const autosave = new PageAutosave(save, recovery);
  autosave.receive(page);
  autosave.edit({ content: 'Keep in memory' });
  expect(autosave.getSnapshot()).toMatchObject({
    draft: { content: 'Keep in memory' },
    recoveryError: expect.stringContaining('Download'),
  });
  await vi.advanceTimersByTimeAsync(800);
  expect(autosave.getSnapshot()).toMatchObject({
    status: 'saved',
    recoveryError: undefined,
  });
  expect(save).toHaveBeenCalledTimes(1);
  autosave.dispose();
});

it('removes recovery only on explicit discard or confirmed deletion, not ordinary disposal', () => {
  const recovery = recoveryStore();
  const autosave = new PageAutosave(vi.fn(), recovery);
  autosave.receive(page);
  autosave.edit({ content: 'Keep' });
  autosave.dispose();
  expect(recovery.read(page)?.draft.content).toBe('Keep');
  autosave.dispose(true);
  expect(recovery.read(page)).toBeUndefined();
});
