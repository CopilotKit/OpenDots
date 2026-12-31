import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVoice } from '../src/client/useVoice';

const api = vi.hoisted(() => vi.fn());
vi.mock('../src/client/api', () => ({ api, authHeaders: () => ({}) }));

let voice: ReturnType<typeof useVoice>;
let root: ReactTestRenderer;
let pc: FakePeer;
const onSaved = vi.fn();
const track = { stop: vi.fn(), enabled: true };

class FakePeer {
  connectionState = 'new';
  onconnectionstatechange?: () => void;
  channel = { close: vi.fn(), readyState: 'open' };
  close = vi.fn();
  constructor() {
    // The test needs the peer created by the hook, like a browser constructor.
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    pc = this;
  }
  createDataChannel() {
    return this.channel;
  }
  addTrack() {}
  async createOffer() {
    return { sdp: 'offer' };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  state(value: string) {
    this.connectionState = value;
    this.onconnectionstatechange?.();
  }
}

function Hook() {
  voice = useVoice('thread', onSaved);
  return null;
}

beforeEach(async () => {
  vi.useFakeTimers();
  onSaved.mockReset();
  track.stop.mockReset();
  track.enabled = true;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('RTCPeerConnection', FakePeer);
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) },
  });
  vi.stubGlobal(
    'Audio',
    class {
      autoplay = false;
      srcObject = null;
      pause() {}
    },
  );
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({}));
  api
    .mockReset()
    .mockImplementation(async (path: string) =>
      path === '/voice/calls'
        ? { id: 'call', sdp: 'answer' }
        : { endedAt: null },
    );
  await act(async () => {
    root = create(createElement(Hook));
  });
  await act(async () => {
    await voice.start();
    pc.state('connected');
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('releases local media and clears ending when the end request stalls', async () => {
  let endSignal: AbortSignal | undefined;
  api.mockImplementation(
    async (
      path: string,
      _method?: string,
      _body?: unknown,
      signal?: AbortSignal,
    ) => {
      if (path === '/voice/calls') return { id: 'call-2', sdp: 'answer' };
      if (path.endsWith('/end')) {
        endSignal = signal;
        return new Promise(() => {});
      }
      return { endedAt: null };
    },
  );

  let endPromise!: Promise<void>;
  await act(async () => {
    endPromise = voice.end();
  });
  expect(voice.status).toBe('ending');
  expect(track.enabled).toBe(false);
  expect(track.stop).not.toHaveBeenCalled();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(9_999);
  });
  expect(voice.status).toBe('ending');
  expect(endSignal?.aborted).toBe(false);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
    await endPromise;
  });
  expect(endSignal?.aborted).toBe(true);
  expect(voice.status).toBe('idle');
  expect(voice.error).toBe(
    'Call ended locally, but server confirmation timed out.',
  );
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(pc.channel.close).toHaveBeenCalledTimes(1);
  expect(pc.close).toHaveBeenCalledTimes(1);
  expect(onSaved).not.toHaveBeenCalled();

  // Ending state is cleared so a new call can start cleanly.
  await act(async () => {
    await voice.start();
    pc.state('connected');
  });
  expect(voice.status).toBe('active');
});

it('does not invoke onSaved when the signal aborts before api resolves', async () => {
  api.mockImplementation(
    async (
      path: string,
      _method?: string,
      _body?: unknown,
      signal?: AbortSignal,
    ) => {
      if (path.endsWith('/end')) {
        return new Promise((resolve) => {
          signal?.addEventListener(
            'abort',
            () => resolve({ error: 'Server returned an unreadable response.' }),
            { once: true },
          );
        });
      }
      return { endedAt: null };
    },
  );

  let endPromise!: Promise<void>;
  await act(async () => {
    endPromise = voice.end();
    await vi.advanceTimersByTimeAsync(10_000);
    await endPromise;
  });

  expect(voice.status).toBe('idle');
  expect(voice.error).toBe(
    'Call ended locally, but server confirmation timed out.',
  );
  expect(onSaved).not.toHaveBeenCalled();
});

it('cancels the hangup deadline after normal server confirmation', async () => {
  let endSignal: AbortSignal | undefined;
  api.mockImplementation(
    async (
      path: string,
      _method?: string,
      _body?: unknown,
      signal?: AbortSignal,
    ) => {
      if (path.endsWith('/end')) {
        endSignal = signal;
        return { ok: true };
      }
      return { endedAt: null };
    },
  );

  await act(async () => {
    await voice.end();
    await vi.advanceTimersByTimeAsync(15_000);
  });

  expect(endSignal?.aborted).toBe(false);
  expect(voice.status).toBe('idle');
  expect(voice.error).toBe('');
  expect(onSaved).toHaveBeenCalledTimes(1);
});
