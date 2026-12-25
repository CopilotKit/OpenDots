import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parallelSources,
  sourcesFromResult,
  webSearchProvider,
} from '../src/server/parallel.js';
import { configured, research } from '../src/server/research.js';
const mcp = vi.hoisted(() => ({
  connect: vi.fn(),
  callTool: vi.fn(),
  close: vi.fn(),
}));
vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect = mcp.connect;
    callTool = mcp.callTool;
    close = mcp.close;
  },
}));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {},
}));
const page = (url = 'https://example.com') => ({
  title: 'Evidence',
  url,
  excerpts: ['Verified evidence.'],
});
const result = (...results: unknown[]) => ({ structuredContent: { results } });
beforeEach(() => {
  vi.clearAllMocks();
  mcp.connect.mockResolvedValue(undefined);
  mcp.close.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());
const signal = new AbortController().signal;
describe('Parallel research', () => {
  it('defaults to Parallel and rejects invalid configuration', () => {
    expect(webSearchProvider()).toBe('parallel');
    expect(webSearchProvider('browser')).toBe('browser');
    expect(webSearchProvider('disabled')).toBe('disabled');
    expect(webSearchProvider('keenable')).toBe('keenable');
    expect(() => webSearchProvider('other')).toThrow('WEB_SEARCH_PROVIDER');
  });
  it('accepts Keenable as a configured provider', () => {
    expect(
      configured({
        mode: 'live',
        apiKey: 'model-key',
        model: 'test-model',
        baseUrl: 'https://model.example',
        webSearchProvider: 'keenable',
      }),
    ).toBe(true);
    expect(
      configured({
        mode: 'live',
        apiKey: 'model-key',
        model: 'test-model',
        baseUrl: 'https://model.example',
        webSearchProvider: 'parallel',
      }),
    ).toBe(true);
  });
  it('searches, extracts and grounds a topic-only brief without a browser', async () => {
    mcp.callTool
      .mockResolvedValueOnce(result(page(), page('https://example.org')))
      .mockResolvedValueOnce(result(page(), page('https://example.org')));
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ choices: [{ message: { content: 'Cited brief.' } }] }),
      );
    vi.stubGlobal('fetch', fetch);
    const output = await research(
      'Compare research methods',
      [],
      {
        mode: 'live',
        apiKey: 'model-key',
        model: 'test-model',
        baseUrl: 'https://model.example',
      },
      signal,
      () => {},
    );
    expect(output.sources).toHaveLength(2);
    expect(mcp.callTool.mock.calls.map(([call]) => call.name)).toEqual([
      'web_search',
      'web_fetch',
    ]);
    expect(mcp.callTool.mock.calls[0][0].arguments.session_id).toBe(
      mcp.callTool.mock.calls[1][0].arguments.session_id,
    );
    expect(
      JSON.parse(fetch.mock.calls[0][1].body).messages[1].content,
    ).toContain('Verified evidence.');
    expect(mcp.close).toHaveBeenCalledOnce();
  });
  it('extracts supplied URLs directly and preserves session identity', async () => {
    mcp.callTool.mockResolvedValue(result(page()));
    await parallelSources(
      {
        objective: 'Read',
        urls: ['https://example.com'],
        sessionId: 'conversation-1',
      },
      {},
      signal,
    );
    expect(mcp.callTool).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: 'web_fetch',
        arguments: expect.objectContaining({ session_id: 'conversation-1' }),
      }),
      undefined,
      expect.anything(),
    );
  });
  it('filters malformed sources, duplicate URLs and unsafe citation schemes', () => {
    expect(
      sourcesFromResult(
        result(
          page(),
          page(),
          page('javascript:alert(1)'),
          { url: 'https://empty.example', excerpts: [] },
          { bad: true },
        ),
      ),
    ).toHaveLength(1);
  });
  it('surfaces provider errors and closes the client', async () => {
    mcp.callTool.mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text: 'rate limit' }],
    });
    await expect(
      parallelSources({ objective: 'Research' }, {}, signal),
    ).rejects.toThrow('Parallel could not complete');
    expect(mcp.close).toHaveBeenCalledOnce();
  });
  it('stops before connecting when cancelled or disabled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      parallelSources({ objective: 'Research' }, {}, controller.signal),
    ).rejects.toThrow();
    await expect(
      parallelSources(
        { objective: 'Research' },
        { webSearchProvider: 'disabled' },
        signal,
      ),
    ).rejects.toThrow('disabled');
    expect(mcp.connect).not.toHaveBeenCalled();
  });
  it('propagates cancellation while reading a provider result', async () => {
    const controller = new AbortController();
    mcp.callTool.mockImplementation(
      async (_call, _schema, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener(
            'abort',
            () => reject(options.signal.reason),
            { once: true },
          );
          queueMicrotask(() => controller.abort());
        }),
    );
    await expect(
      parallelSources(
        { objective: 'Read', urls: ['https://example.com'] },
        {},
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(mcp.close).toHaveBeenCalledOnce();
  });
});

it('preserves long research intent and records partial source failures', async () => {
  const objective =
    'Compare approaches. '.repeat(20) + 'Focus on access for blind users.';
  mcp.callTool
    .mockResolvedValueOnce(result(page(), page('https://other.example')))
    .mockResolvedValueOnce({
      structuredContent: {
        results: [page()],
        errors: [{ url: 'https://other.example', error_type: 'failed' }],
      },
    });
  const warn = vi.fn();
  await parallelSources({ objective, onWarning: warn }, {}, signal);
  expect(mcp.callTool.mock.calls[0][0].arguments.objective).toBe(objective);
  expect(mcp.callTool.mock.calls[1][0].arguments.search_queries).toEqual([
    objective,
  ]);
  expect(
    mcp.callTool.mock.calls[1][0].arguments.objective.length,
  ).toBeLessThanOrEqual(200);
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('coverage is incomplete'),
  );
});

describe('Keenable provider', () => {
  const config = {
    webSearchProvider: 'keenable',
    mode: 'live',
    apiKey: 'model-key',
    model: 'test-model',
    baseUrl: 'https://model.example',
  } as const;
  const hit = {
    url: 'https://example.com',
    title: 'Example',
    snippet: 'Text.',
  };

  it('grounds a live brief using keyless search without sending preferences or credentials', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ results: [hit] }))
      .mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content: 'Cited brief.' } }] }),
      );
    vi.stubGlobal('fetch', fetch);
    const progress = vi.fn();
    const result = await research(
      'Compare',
      [{ id: 'memory', text: 'private preference', createdAt: 1 }],
      { ...config, parallelApiKey: 'unused-key' },
      signal,
      progress,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.keenable.ai/v1/search/public');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Keenable-Title': 'OpenDots',
    });
    expect(JSON.parse(init.body)).toEqual({ query: 'Compare', max_results: 5 });
    const modelInput = JSON.parse(fetch.mock.calls[1][1].body).messages[1]
      .content;
    expect(modelInput).toContain('Text.');
    expect(modelInput).toContain('private preference');
    expect(result.sources).toEqual([
      { title: 'Example', url: hit.url, excerpt: 'Text.' },
    ]);
    expect(progress).toHaveBeenCalledWith(expect.stringContaining('Keenable'));
    expect(mcp.connect).not.toHaveBeenCalled();
  });
  it('uses the keyed endpoint for a supplied URL and omits the session ID', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ results: [hit] }));
    vi.stubGlobal('fetch', fetch);
    await parallelSources(
      { objective: 'Read', urls: [hit.url], sessionId: 'local-thread' },
      { ...config, keenableApiKey: 'key' },
      signal,
    );
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://api.keenable.ai/v1/search');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-API-Key': 'key',
    });
    expect(JSON.parse(init.body)).toEqual({ query: hit.url, max_results: 1 });
  });
  it('sends one query with the Dot objective and filters duplicate, unsafe and empty results', async () => {
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        results: [
          hit,
          hit,
          { ...hit, url: 'https://user:pass@example.com' },
          { ...hit, url: 'javascript:alert(1)' },
          { ...hit, url: 'not-a-url' },
          { url: 'https://empty.example' },
          { url: 'https://blank.example', snippet: ' ' },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const warn = vi.fn();
    const sources = await parallelSources(
      {
        objective: 'Compare',
        searchQueries: ['first', 'second'],
        onWarning: warn,
      },
      config,
      signal,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      query: 'first second',
      objective: 'Compare',
      max_results: 5,
    });
    expect(sources).toEqual([
      { title: 'Example', url: hit.url, text: 'Text.' },
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('coverage is incomplete'),
    );
  });
  it('reads at most five requested pages and reports limited coverage', async () => {
    const urls = Array.from({ length: 6 }, (_, i) => hit.url + '/' + i);
    const fetch = vi.fn().mockImplementation((_url, init) => {
      const url = JSON.parse(init.body).query;
      return Response.json({ results: [{ ...hit, url }, hit] });
    });
    vi.stubGlobal('fetch', fetch);
    const warn = vi.fn();
    const sources = await parallelSources(
      { objective: 'Read', urls, onWarning: warn },
      config,
      signal,
    );
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(sources.map((source) => source.url)).toEqual(urls.slice(0, 5));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('five URLs'));
  });
  it('does not retry a rejected key anonymously or expose the provider response', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response('private provider detail', { status: 401 }),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(
      parallelSources(
        { objective: 'Compare' },
        { ...config, keenableApiKey: 'key' },
        signal,
      ),
    ).rejects.toThrow(/^Keenable search failed \(401\)\.$/);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each([
    { results: [] },
    { results: null },
    { results: [{ url: hit.url }] },
  ])('rejects unusable evidence %j before calling a model', async (data) => {
    const fetch = vi.fn().mockResolvedValue(Response.json(data));
    vi.stubGlobal('fetch', fetch);
    await expect(
      research('Compare', [], config, signal, vi.fn()),
    ).rejects.toThrow('Keenable');
    expect(fetch).toHaveBeenCalledOnce();
  });
  it('skips provider calls for sample briefs, cancelled requests and unsafe direct URLs', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const sample = await research(
      'Compare',
      [],
      { ...config, mode: 'sample' },
      signal,
      vi.fn(),
    );
    expect(sample.sample).toBe(true);
    await expect(
      parallelSources({ objective: 'Compare' }, config, AbortSignal.abort()),
    ).rejects.toThrow();
    await expect(
      parallelSources(
        { objective: 'Read', urls: ['https://user:pass@example.com'] },
        config,
        signal,
      ),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(mcp.connect).not.toHaveBeenCalled();
  });
});
