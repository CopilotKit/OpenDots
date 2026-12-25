import { build } from 'vite';
import { expect, it } from 'vitest';

const fixture = `
  import { getKnownSchemaKeys } from '@a2ui/web_core/resolution';
  import { z as compat } from 'zod/v3';
  import { z } from 'zod';

  const props = compat.object({ title: compat.string() }).refine(() => true);
  export const keys = [...getKnownSchemaKeys(props.optional())];
  export const type = z.toJSONSchema(z.string()).type;
`;

it('unwraps A2UI schemas in the client bundle and keeps Zod 4 for the app', async () => {
  const id = 'virtual:a2ui-check';
  const result = await build({
    logLevel: 'error',
    plugins: [
      {
        name: 'a2ui-check',
        resolveId: (source) => (source === id ? id : null),
        load: (source) => (source === id ? fixture : null),
      },
    ],
    build: {
      write: false,
      rolldownOptions: { input: id, preserveEntrySignatures: 'strict' },
    },
  });
  if (!('output' in result)) throw new Error('Expected one client build');
  const entry = result.output.find(
    (chunk) => chunk.type === 'chunk' && chunk.isEntry,
  );
  if (entry?.type !== 'chunk') throw new Error('Missing client entry');
  const url =
    'data:text/javascript;base64,' + Buffer.from(entry.code).toString('base64');
  const probe = await import(/* @vite-ignore */ url);
  expect(probe.keys).toEqual(['title']);
  expect(probe.type).toBe('string');
});
