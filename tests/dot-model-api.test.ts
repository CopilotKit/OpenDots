import { expect, it } from 'vitest';
import {
  DEFAULT_DOT_MAX_OUTPUT_TOKENS,
  dotMaxOutputTokensFromEnv,
  dotModelApiFromEnv,
} from '../src/server/platform-config.js';

it('keeps Chat Completions and the existing output budget by default', () => {
  expect(dotModelApiFromEnv({})).toBe('chat-completions');
  expect(dotModelApiFromEnv({ DOT_MODEL_API: ' ' })).toBe('chat-completions');
  expect(dotMaxOutputTokensFromEnv({})).toBe(DEFAULT_DOT_MAX_OUTPUT_TOKENS);
  expect(DEFAULT_DOT_MAX_OUTPUT_TOKENS).toBe(2200);
});

it('accepts the Responses API and a positive output budget', () => {
  expect(dotModelApiFromEnv({ DOT_MODEL_API: ' responses ' })).toBe(
    'responses',
  );
  expect(dotMaxOutputTokensFromEnv({ DOT_MAX_OUTPUT_TOKENS: ' 8192 ' })).toBe(
    8192,
  );
});

it('rejects unknown APIs and invalid output budgets at startup', () => {
  for (const value of ['Responses', 'completions', 'responses-v2'])
    expect(() => dotModelApiFromEnv({ DOT_MODEL_API: value })).toThrow(
      /DOT_MODEL_API/,
    );
  for (const value of ['0', '-1', '1.5', 'many', '9007199254740992'])
    expect(() =>
      dotMaxOutputTokensFromEnv({ DOT_MAX_OUTPUT_TOKENS: value }),
    ).toThrow(/DOT_MAX_OUTPUT_TOKENS/);
});
