import type { Page } from '../../server/pages';
import type { PageDraft } from './autosave';

const PREFIX = 'opendots-page-draft:';
const SCOPE = 'opendots-page-draft-scope';
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const MAX_DRAFTS = 20;
const MAX_CHARACTERS = 1_000_000;
let generation = 0;

interface StoredPageDraft {
  version: 1;
  revision: number;
  updatedAt: number;
  draft: PageDraft;
}
export interface DraftStorage {
  read(page: Page): StoredPageDraft | undefined;
  write(page: Page, draft: PageDraft): void;
  remove(page: Page): void;
}

function browserStorage(): Storage | undefined {
  try {
    return sessionStorage;
  } catch {
    return undefined;
  }
}

function parse(value: string | null): StoredPageDraft | undefined {
  if (!value || value.length > 610_000) return;
  try {
    const data = JSON.parse(value) as StoredPageDraft;
    if (
      data?.version !== 1 ||
      !Number.isSafeInteger(data.revision) ||
      data.revision < 1 ||
      !Number.isFinite(data.updatedAt) ||
      data.updatedAt < Date.now() - MAX_AGE ||
      data.updatedAt > Date.now() + 60_000 ||
      typeof data.draft?.title !== 'string' ||
      data.draft.title.length > 160 ||
      typeof data.draft.content !== 'string' ||
      data.draft.content.length > 100000 ||
      (data.draft.parentId !== null &&
        (typeof data.draft.parentId !== 'string' ||
          data.draft.parentId.length > 256))
    )
      return;
    return {
      version: 1,
      revision: data.revision,
      updatedAt: data.updatedAt,
      draft: {
        title: data.draft.title,
        content: data.draft.content,
        parentId: data.draft.parentId,
      },
    };
  } catch {
    return undefined;
  }
}

/** Tab-local recovery, with no token or server credentials in the records. */
export function createDraftStorage(storage = browserStorage()): DraftStorage {
  const session = generation;
  let scope: string | undefined;
  try {
    scope = storage?.getItem(SCOPE) ?? '0';
  } catch {
    // Each operation reports unavailable storage to the autosave controller.
  }
  const current = () => {
    if (!storage || scope === undefined)
      throw new Error('Draft storage is unavailable.');
    if (session !== generation || (storage.getItem(SCOPE) ?? '0') !== scope)
      throw new Error('The editing session changed.');
    return storage;
  };
  const prefix = `${PREFIX}${scope}:`;
  const key = (page: Page) => prefix + JSON.stringify([page.spaceId, page.id]);
  const entries = (store: Storage) => {
    const keys = Array.from({ length: store.length }, (_, index) =>
      store.key(index),
    ).filter((key): key is string => !!key?.startsWith(prefix));
    return keys.flatMap((key) => {
      const value = store.getItem(key);
      if (!parse(value)) {
        store.removeItem(key);
        return [];
      }
      return [{ key, value: value! }];
    });
  };
  return {
    read(page) {
      const store = current();
      const value = entries(store).find((entry) => entry.key === key(page));
      return parse(value?.value ?? null);
    },
    write(page, draft) {
      const store = current();
      const value = JSON.stringify({
        version: 1,
        revision: page.revision,
        updatedAt: Date.now(),
        draft: {
          title: draft.title,
          content: draft.content,
          parentId: draft.parentId,
        },
      });
      if (!parse(value)) throw new Error('Draft is too large to recover.');
      const others = entries(store).filter((entry) => entry.key !== key(page));
      if (
        others.length >= MAX_DRAFTS ||
        others.reduce(
          (total, entry) => total + entry.value.length,
          value.length,
        ) > MAX_CHARACTERS
      )
        throw new Error('Draft storage is full.');
      // Do not evict another unsaved page to make room for this one.
      store.setItem(key(page), value);
    },
    remove(page) {
      current().removeItem(key(page));
    },
  };
}

/** Changing credentials invalidates old controllers as well as their records. */
export function clearPageDrafts() {
  generation++;
  const storage = browserStorage();
  if (!storage) return;
  try {
    const scope = Number(storage.getItem(SCOPE) ?? '0');
    storage.setItem(SCOPE, String(Number.isSafeInteger(scope) ? scope + 1 : 1));
  } catch {
    // Still try removing records when storage has no room for the scope key.
  }
  try {
    const keys = Array.from({ length: storage.length }, (_, index) =>
      storage.key(index),
    );
    for (const key of keys)
      if (key?.startsWith(PREFIX)) storage.removeItem(key);
  } catch {
    // A browser storage failure must not prevent changing credentials.
  }
}
