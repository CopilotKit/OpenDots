import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('../src/client/api', () => ({ api: vi.fn() }));
vi.mock('../src/client/editor/DocumentMenu', () => ({
  DocumentMenu: () => null,
}));
vi.mock('../src/client/editor/RichEditor', () => ({ default: () => null }));
vi.mock('../src/client/PageConversation', () => ({
  PageConversation: () => null,
}));
import { PageDocument } from '../src/client/PageDocument';

const page = {
  id: 'a',
  spaceId: 'space',
  parentId: null,
  title: 'AI Coworkers: OpenAI Dots vs Meta Muse vs OpenDots',
  content: 'text',
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  sourceThreadId: null,
};
const props = {
  page,
  pages: [page],
  workspace: {} as never,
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
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', {
    confirm: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
});

it('wraps and grows the page title while keeping it single-line', async () => {
  const node = {
    clientWidth: 500,
    scrollHeight: 88,
    style: {} as Record<string, string>,
  };
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(createElement(PageDocument, props), {
      createNodeMock: (element) => {
        const candidate = element as {
          type?: string;
          props?: Record<string, unknown>;
        };
        return candidate.type === 'textarea' &&
          candidate.props?.['aria-label'] === 'Page title'
          ? node
          : null;
      },
    });
  });
  const title = root.root.findByProps({ 'aria-label': 'Page title' });
  expect(title.type).toBe('textarea');
  expect(title.props.rows).toBe(1);
  expect(node.style.height).toBe('88px');
  const preventDefault = vi.fn();
  title.props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: false },
    preventDefault,
  });
  expect(preventDefault).toHaveBeenCalled();
  await act(async () => root.unmount());
});
