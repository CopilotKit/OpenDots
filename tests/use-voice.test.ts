import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVoice } from '../src/client/useVoice';
const api = vi.hoisted(() => vi.fn());
vi.mock('../src/client/api', () => ({ api, authHeaders: () => ({}) }));
let voice: ReturnType<typeof useVoice>;
let saved: ReturnType<typeof vi.fn<() => void>>;
let root: ReactTestRenderer;
let pc: FakePeer;
const track = { stop: vi.fn(), enabled: true };
class FakePeer {
  connectionState = 'new';
  onconnectionstatechange?: () => void;
  channel = { close: vi.fn(), readyState: 'open' };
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
  close() {}
  state(value: string) {
    this.connectionState = value;
    this.onconnectionstatechange?.();
  }
}
function Hook() {
  voice = useVoice('thread', saved);
  return null;
}
beforeEach(async () => {
  vi.useFakeTimers();
  saved = vi.fn();
  track.stop.mockClear();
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
const ends = () => api.mock.calls.filter(([path]) => path.endsWith('/end'));
it('allows a transient disconnect to recover within five seconds', async () => {
  await act(async () => {
    pc.state('disconnected');
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(ends()).toHaveLength(0);
  await act(async () => {
    pc.state('connected');
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(ends()).toHaveLength(0);
  expect(voice.status).toBe('active');
});
it('ends a persistent disconnect after five seconds, not before', async () => {
  await act(async () => {
    pc.state('disconnected');
    await vi.advanceTimersByTimeAsync(4999);
  });
  expect(ends()).toHaveLength(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(ends()).toHaveLength(1);
  expect(voice.status).toBe('idle');
});
it('does not extend the grace window on repeated disconnected events', async () => {
  await act(async () => {
    pc.state('disconnected');
    await vi.advanceTimersByTimeAsync(3000);
    pc.state('disconnected');
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(ends()).toHaveLength(1);
});
it('ends failed connections immediately and cancels a pending grace timer', async () => {
  await act(async () => {
    pc.state('disconnected');
    pc.state('failed');
  });
  expect(ends()).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(ends()).toHaveLength(1);
});
it('clears disconnect timers on manual end', async () => {
  await act(async () => {
    pc.state('disconnected');
    await voice.end();
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(ends()).toHaveLength(1);
});
it('clears disconnect timers on unmount', async () => {
  await act(async () => {
    pc.state('disconnected');
    root.unmount();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(ends()).toHaveLength(0);
});
it('bounds the ending state and releases media when hangup never settles', async () => {
  let signal: AbortSignal | undefined;
  api.mockImplementation(
    (
      path: string,
      _method?: string,
      _body?: unknown,
      requestSignal?: AbortSignal,
    ) => {
      if (path === '/voice/calls')
        return Promise.resolve({ id: 'call', sdp: 'answer' });
      if (path === '/voice/calls/call/end') {
        signal = requestSignal;
        return new Promise((_resolve, reject) => {
          requestSignal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      }
      return Promise.resolve({ endedAt: null });
    },
  );
  let pending!: Promise<void>;
  await act(async () => {
    pending = voice.end();
  });
  expect(voice.status).toBe('ending');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(9999);
  });
  expect(voice.status).toBe('ending');
  expect(signal?.aborted).toBe(false);
  expect(track.enabled).toBe(false);
  expect(track.stop).not.toHaveBeenCalled();
  expect(saved).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
    await pending;
  });
  expect(signal?.aborted).toBe(true);
  expect(voice.status).toBe('idle');
  expect(voice.error).toBe(
    'The call stopped locally, but server confirmation was unavailable.',
  );
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(pc.channel.close).toHaveBeenCalledTimes(1);
  expect(saved).not.toHaveBeenCalled();
});
it('reports an unavailable confirmation when abort resolves while reading the response', async () => {
  let resolveResponse!: (value: unknown) => void;
  api.mockImplementation(
    (
      path: string,
      _method?: string,
      _body?: unknown,
      requestSignal?: AbortSignal,
    ) => {
      if (path === '/voice/calls')
        return Promise.resolve({ id: 'call', sdp: 'answer' });
      if (path === '/voice/calls/call/end') {
        return new Promise((resolve) => {
          resolveResponse = resolve;
          requestSignal?.addEventListener('abort', () =>
            resolve({ error: 'unreadable' }),
          );
        });
      }
      return Promise.resolve({ endedAt: null });
    },
  );
  let pending!: Promise<void>;
  await act(async () => {
    pending = voice.end();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10000);
    await pending;
  });
  expect(resolveResponse).toBeTypeOf('function');
  expect(voice.status).toBe('idle');
  expect(voice.error).toBe(
    'The call stopped locally, but server confirmation was unavailable.',
  );
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(saved).not.toHaveBeenCalled();
});
it('clears the hangup deadline and reports the saved call after confirmation', async () => {
  await act(async () => {
    await voice.end();
    await vi.advanceTimersByTimeAsync(10000);
  });
  expect(saved).toHaveBeenCalledTimes(1);
  expect(voice.error).toBe('');
  expect(voice.status).toBe('idle');
  expect(track.stop).toHaveBeenCalledTimes(1);
});
