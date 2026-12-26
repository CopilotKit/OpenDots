import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
vi.mock('../src/client/api', () => ({ api: vi.fn() }));
import { api } from '../src/client/api';
import {
  decidePageReview,
  isDeletedReview,
} from '../src/client/page-review-decision';
import { PageReviewCard } from '../src/client/PageReviewCard';

beforeEach(() => {
  vi.mocked(api).mockReset();
});

it('declines malformed drafts without validating or saving them', async () => {
  vi.mocked(api).mockResolvedValue(null);
  expect(
    await decidePageReview('thread', 'call', { title: '' }, false),
  ).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith('/conversations/thread/reviewed-page/call');
});

it('recovers an already committed save instead of emitting a decline', async () => {
  const page = { id: 'saved', spaceId: 'space' };
  vi.mocked(api).mockResolvedValue(page);
  expect(await decidePageReview('thread', 'call', {}, false)).toBe(page);
  expect(api).toHaveBeenCalledTimes(1);
});

it('recognizes a saved review whose page was deleted without saving again', async () => {
  const draft = { title: 'Brief', content: 'Evidence', spaceId: 'space' };
  const deleted = {
    deleted: true,
    pageId: 'gone',
    spaceId: 'space',
    reviewDraft: draft,
  };
  vi.mocked(api).mockResolvedValue(deleted);
  const result = await decidePageReview('thread', 'call', draft, true);
  expect(isDeletedReview(result)).toBe(true);
  expect(result).toBe(deleted);
  expect(
    vi.mocked(api).mock.calls.filter((call) => call[1] === 'POST'),
  ).toHaveLength(0);
  expect(isDeletedReview({ id: 'page' })).toBe(false);
  expect(isDeletedReview(null)).toBe(false);
});

it('rejects a changed draft for a review whose page was deleted', async () => {
  vi.mocked(api).mockResolvedValue({
    deleted: true,
    pageId: 'gone',
    spaceId: 'space',
    reviewDraft: { title: 'Brief', content: 'Evidence', spaceId: 'space' },
  });
  await expect(
    decidePageReview(
      'thread',
      'call',
      { title: 'Brief', content: 'Changed', spaceId: 'space' },
      true,
    ),
  ).rejects.toThrow('different draft');
});

it('does not decide or save when receipt recovery fails', async () => {
  vi.mocked(api).mockRejectedValue(new Error('Access revoked'));
  await expect(decidePageReview('thread', 'call', {}, false)).rejects.toThrow(
    'Access revoked',
  );
  expect(api).toHaveBeenCalledTimes(1);
});

it('checks for a receipt before retrying a save whose response was lost', async () => {
  const draft = { title: 'Brief', content: 'Evidence', spaceId: 'space' };
  const page = { id: 'saved', ...draft, reviewDraft: draft };
  vi.mocked(api)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('Connection lost'));
  await expect(decidePageReview('thread', 'call', draft, true)).rejects.toThrow(
    'Connection lost',
  );
  vi.mocked(api).mockResolvedValueOnce(page);
  expect(await decidePageReview('thread', 'call', draft, true)).toBe(page);
  expect(
    vi.mocked(api).mock.calls.filter((call) => call[1] === 'POST'),
  ).toHaveLength(1);
});

it('rejects a changed restored draft before sending a decision or another save', async () => {
  const original = {
    title: 'Brief',
    content: 'Approved text',
    spaceId: 'space',
  };
  const page = {
    id: 'saved',
    ...original,
    content: 'The page was edited later.',
    reviewDraft: original,
  };
  vi.mocked(api).mockResolvedValue(page);
  expect(
    await decidePageReview('thread', 'call', original, true),
  ).toMatchObject({ id: 'saved' });
  for (const changed of [
    { ...original, title: 'Changed' },
    { ...original, content: 'Changed' },
    { ...original, spaceId: 'other' },
  ]) {
    await expect(
      decidePageReview('thread', 'call', changed, true),
    ).rejects.toThrow('different draft');
  }
  expect(
    vi.mocked(api).mock.calls.filter((call) => call[1] === 'POST'),
  ).toHaveLength(0);
});

it('forwards an existing page target and its revision when approving a review', async () => {
  const draft = {
    title: 'Brief',
    content: 'Updated evidence',
    spaceId: 'space',
    pageId: 'page',
    expectedRevision: 2,
  };
  const page = { id: 'page', spaceId: 'space', reviewDraft: draft };
  vi.mocked(api).mockResolvedValueOnce(null).mockResolvedValueOnce(page);
  expect(await decidePageReview('thread', 'call', draft, true)).toBe(page);
  expect(api).toHaveBeenLastCalledWith(
    '/conversations/thread/reviewed-page',
    'POST',
    { ...draft, toolCallId: 'call' },
  );
});

it('normalizes explicit null target fields from strict tool output to a new page', async () => {
  const draft = {
    title: 'Brief',
    content: 'Evidence',
    spaceId: 'space',
    pageId: null,
    expectedRevision: null,
  };
  vi.mocked(api)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: 'saved', spaceId: 'space' });
  await decidePageReview('thread', 'call', draft, true);
  expect(api).toHaveBeenLastCalledWith(
    '/conversations/thread/reviewed-page',
    'POST',
    {
      title: 'Brief',
      content: 'Evidence',
      spaceId: 'space',
      toolCallId: 'call',
    },
  );
});

it('rejects a changed page target or base revision on a restored review', async () => {
  const original = {
    title: 'Brief',
    content: 'Approved text',
    spaceId: 'space',
    pageId: 'page',
    expectedRevision: 2,
  };
  vi.mocked(api).mockResolvedValue({
    id: 'page',
    spaceId: 'space',
    revision: 3,
    reviewDraft: original,
  });
  expect(
    await decidePageReview('thread', 'call', original, true),
  ).toMatchObject({ id: 'page' });
  for (const changed of [
    { ...original, pageId: 'other-page' },
    { ...original, expectedRevision: 3 },
  ]) {
    await expect(
      decidePageReview('thread', 'call', changed, true),
    ).rejects.toThrow('different draft');
  }
  expect(
    vi.mocked(api).mock.calls.filter((call) => call[1] === 'POST'),
  ).toHaveLength(0);
});

it('hides decisions and unsaved claims until the persisted receipt is checked', () => {
  const html = renderToStaticMarkup(
    <PageReviewCard
      args={{ title: 'Brief', content: 'Evidence', spaceId: 'space' }}
      status="executing"
      respond={async () => {}}
      threadId="thread"
      toolCallId="call"
      onSaved={() => {}}
    />,
  );
  expect(html).toContain('Checking whether this draft was already saved.');
  expect(html).not.toContain('Decline');
  expect(html).not.toContain('Approve &amp; save');
  expect(html).not.toContain('Nothing is saved');
});

it('does not claim a canceled or declined review was unsaved before recovering its receipt', () => {
  for (const result of [
    undefined,
    JSON.stringify({ approved: false }),
    JSON.stringify({ status: 'stopped' }),
  ]) {
    const html = renderToStaticMarkup(
      <PageReviewCard
        args={{}}
        status="complete"
        result={result}
        threadId="thread"
        toolCallId="call"
        onSaved={() => {}}
      />,
    );
    expect(html).toContain('Checking whether this draft was already saved.');
    expect(html).not.toContain('No page was saved.');
    expect(html).not.toContain('Decline');
  }
});

it('renders a Markdown table in the draft as a table, not raw pipe text', () => {
  const content = '| Category | Score |\n| --- | --- |\n| Speed | 9 |';
  const html = renderToStaticMarkup(
    <PageReviewCard
      args={{ title: 'Brief', content, spaceId: 'space' }}
      status="executing"
      respond={async () => {}}
      threadId="thread"
      toolCallId="call"
      onSaved={() => {}}
    />,
  );
  expect(html).toContain('<table>');
  expect(html).toContain('<th>Category</th>');
  expect(html).toContain('<td>Speed</td>');
  expect(html).not.toContain('| Category |');
});
