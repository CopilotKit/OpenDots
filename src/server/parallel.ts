import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';

export type WebSearchProvider =
  'parallel' | 'browser' | 'disabled' | 'keenable';
export interface WebConfig {
  webSearchProvider?: WebSearchProvider;
  parallelApiKey?: string;
  keenableApiKey?: string;
}
export function webSearchProvider(value?: string): WebSearchProvider {
  if (!value) return 'parallel';
  if (
    value === 'parallel' ||
    value === 'browser' ||
    value === 'disabled' ||
    value === 'keenable'
  )
    return value;
  throw new Error(
    'WEB_SEARCH_PROVIDER must be parallel, browser, disabled, or keenable.',
  );
}
export function searchProviderName({
  webSearchProvider = 'parallel',
}: WebConfig) {
  if (webSearchProvider === 'parallel') return 'Parallel';
  if (webSearchProvider === 'keenable') return 'Keenable';
}
const source = z.object({
  url: z
    .string()
    .url()
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password
      );
    }),
  title: z.string().nullable().optional(),
  excerpts: z.array(z.string()).default([]),
});
export interface WebSource {
  title: string;
  url: string;
  text: string;
}
/** @internal */
export function sourcesFromResult(
  result: unknown,
  warn: (message: string) => void = () => {},
): WebSource[] {
  const envelope = z
    .object({
      isError: z.boolean().optional(),
      structuredContent: z.unknown().optional(),
      content: z
        .array(z.object({ type: z.string(), text: z.string().optional() }))
        .optional(),
    })
    .parse(result);
  if (envelope.isError)
    throw new Error(
      'Parallel could not complete the web request. Retry later or check the provider quota.',
    );
  let data = envelope.structuredContent;
  if (!data) {
    const text = envelope.content?.find((item) => item.type === 'text')?.text;
    try {
      data = JSON.parse(text ?? '');
    } catch {
      throw new Error('Parallel returned an invalid response.');
    }
  }
  const parsed = z
    .object({
      results: z.array(z.unknown()),
      errors: z.array(z.unknown()).optional(),
      warnings: z.array(z.unknown()).nullable().optional(),
    })
    .parse(data);
  if (parsed.errors?.length)
    warn(
      `The provider reported ${parsed.errors.length} source extraction error(s); coverage is incomplete.`,
    );
  if (parsed.warnings?.length)
    warn(
      'The provider returned warnings; some source evidence may be incomplete.',
    );
  let discarded = 0;
  const seen = new Set<string>();
  const sources = parsed.results
    .flatMap((item) => {
      const parsedSource = source.safeParse(item);
      if (!parsedSource.success) {
        discarded++;
        return [];
      }
      const value = parsedSource.data;
      if (seen.has(value.url)) return [];
      if (!value.excerpts.some((text) => text.trim())) {
        discarded++;
        return [];
      }
      seen.add(value.url);
      return [
        {
          title: value.title || value.url,
          url: value.url,
          text: value.excerpts.join('\n').slice(0, 6000),
        },
      ];
    })
    .slice(0, 5);
  if (discarded)
    warn(
      `Skipped ${discarded} malformed or empty source result(s); coverage is incomplete.`,
    );
  return sources;
}
interface WebRequest {
  objective: string;
  urls?: string[];
  sessionId?: string;
  searchQueries?: string[];
  onWarning?: (message: string) => void;
}
const keenableResult = source.pick({ url: true, title: true }).extend({
  snippet: z.string().trim().min(1),
});
async function keenableSources(
  request: WebRequest,
  config: WebConfig,
  signal: AbortSignal,
): Promise<WebSource[]> {
  const apiKey = config.keenableApiKey?.trim();
  const endpoint = apiKey
    ? 'https://api.keenable.ai/v1/search'
    : 'https://api.keenable.ai/v1/search/public';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) headers['X-API-Key'] = apiKey;
  else headers['X-Keenable-Title'] = 'OpenDots';

  // Keenable reads a URL directly when it is the entire search query.
  const urls = z.array(source.shape.url).parse(request.urls ?? []);
  const keywords = request.searchQueries?.join(' ').trim();
  const queries = urls.length
    ? urls.slice(0, 5)
    : [keywords || request.objective];
  const sources = new Map<string, WebSource>();
  let discarded = 0;
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  for (const query of queries) {
    boundedSignal.throwIfAborted();
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      redirect: 'error',
      body: JSON.stringify({
        query,
        max_results: urls.length ? 1 : 5,
        objective:
          !urls.length && keywords
            ? Array.from(request.objective).slice(0, 1000).join('')
            : undefined,
      }),
      signal: boundedSignal,
    });
    if (!response.ok)
      throw new Error(`Keenable search failed (${response.status}).`);
    const data = z
      .object({ results: z.array(z.unknown()) })
      .safeParse(await response.json().catch(() => null));
    boundedSignal.throwIfAborted();
    if (!data.success)
      throw new Error('Keenable returned an invalid response.');
    for (const item of data.data.results) {
      const parsed = keenableResult.safeParse(item);
      if (!parsed.success) {
        discarded++;
        continue;
      }
      const { url, title, snippet } = parsed.data;
      if (!sources.has(url))
        sources.set(url, {
          title: title || url,
          url,
          text: snippet.slice(0, 6000),
        });
      if (urls.length || sources.size === 5) break;
    }
  }
  if (!sources.size)
    throw new Error('Keenable found no usable source evidence.');
  if (discarded)
    request.onWarning?.(
      `Skipped ${discarded} malformed or empty Keenable result(s); coverage is incomplete.`,
    );
  if (urls.length > sources.size)
    request.onWarning?.(
      'Some requested URLs could not be read. Keenable reads up to five URLs.',
    );
  return [...sources.values()];
}
// src/server (tsx and tests) and dist/server/server (the production build) both
// sit below the repository package.json. Walk up so either layout resolves it.
function opendotsPackageVersion(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const parsed: unknown = JSON.parse(
        readFileSync(join(directory, 'package.json'), 'utf8'),
      );
      if (
        parsed &&
        typeof parsed === 'object' &&
        'name' in parsed &&
        parsed.name === 'opendots' &&
        'version' in parsed &&
        typeof parsed.version === 'string' &&
        parsed.version.length > 0
      )
        return parsed.version;
    } catch (error) {
      const missing =
        error instanceof Error && 'code' in error && error.code === 'ENOENT';
      if (!missing) throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error('Could not read the OpenDots version from package.json.');
}
export async function parallelSources(
  request: WebRequest,
  config: WebConfig,
  signal: AbortSignal,
): Promise<WebSource[]> {
  signal.throwIfAborted();
  const provider = config.webSearchProvider ?? 'parallel';
  if (provider === 'keenable') return keenableSources(request, config, signal);
  if (provider !== 'parallel')
    throw new Error('Parallel web research is disabled.');
  const version = opendotsPackageVersion();
  const client = new Client({ name: 'opendots', version });
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  // Identify aggregate project usage, without user or installation identifiers.
  const headers: Record<string, string> = {
    'User-Agent': `opendots/${version}`,
  };
  if (config.parallelApiKey)
    headers.Authorization = `Bearer ${config.parallelApiKey}`;
  const transport = new StreamableHTTPClientTransport(
    new URL('https://search.parallel.ai/mcp'),
    {
      requestInit: { headers },
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          signal: AbortSignal.any([
            boundedSignal,
            ...(init?.signal ? [init.signal] : []),
          ]),
        }),
    },
  );
  const session_id = request.sessionId ?? randomUUID();
  // Send only the requested research objective and URLs, never memories or the full transcript.
  const objective = request.objective;
  const search_queries = request.searchQueries ?? [objective];
  const warn = request.onWarning ?? (() => {});
  try {
    await client.connect(transport);
    let urls = request.urls;
    if (!urls?.length) {
      const found = sourcesFromResult(
        await client.callTool(
          {
            name: 'web_search',
            arguments: { objective, search_queries, session_id },
          },
          undefined,
          { signal: boundedSignal },
        ),
        warn,
      );
      urls = found.map((page) => page.url);
      if (!urls.length)
        throw new Error(
          'Parallel found no usable sources. Try a more specific research request.',
        );
    }
    for (const url of urls) source.shape.url.parse(url);
    const pages = sourcesFromResult(
      await client.callTool(
        {
          name: 'web_fetch',
          arguments: {
            urls: urls.slice(0, 5),
            objective:
              objective.length <= 200
                ? objective
                : 'Extract source evidence relevant to the supplied research queries.',
            search_queries,
            session_id,
          },
        },
        undefined,
        { signal: boundedSignal },
      ),
      warn,
    );
    if (urls.length > 5)
      warn('Only the first five URLs were read; coverage is limited.');
    if (pages.length < Math.min(urls.length, 5))
      warn('Some requested sources could not be read; coverage is incomplete.');
    boundedSignal.throwIfAborted();
    if (!pages.length)
      throw new Error('Parallel could not extract usable source evidence.');
    return pages;
  } finally {
    await client.close().catch(() => {});
  }
}
