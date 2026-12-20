import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useVoice } from '../src/client/useVoice';
const api = vi.hoisted(() => vi.fn());
vi.mock('../src/client/api', () => ({ api, authHeaders: () => ({}) }));
let voice: ReturnType<typeof useVoice>;
let root: ReactTestRenderer;
let pc: FakePeer;
const track = { stop: vi.fn(), enabled: true };
const onSaved = vi.fn();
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
  voice = useVoice('thread', onSaved);
  return null;
}
beforeEach(async () => {
  track.enabled = true;
  track.stop.mockClear();
  onSaved.mockClear();
  vi.useFakeTimers();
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

it.each(['reject', 'resolve'] as const)(
  'releases local media when a stalled hangup request aborts (%s)',
  async (completion) => {
    api.mockImplementation(
      (path: string, _method: string, _body: unknown, signal?: AbortSignal) => {
        if (path.endsWith('/end'))
          return new Promise((resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                // api() catches response-body errors after successful headers.
                if (completion === 'resolve') resolve({});
                else reject(signal.reason);
              },
              { once: true },
            );
          });
        return Promise.resolve({ endedAt: null });
      },
    );
    let hangup!: Promise<void>;
    await act(async () => {
      hangup = voice.end();
    });
    expect(voice.status).toBe('ending');
    expect(track.enabled).toBe(false);
    expect(track.stop).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
      await hangup;
    });
    expect(voice.status).toBe('idle');
    expect(voice.error).toContain('Hangup timed out');
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(pc.channel.close).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
    expect(ends()).toHaveLength(1);
    api.mockResolvedValueOnce({ id: 'next-call', sdp: 'answer' });
    await act(async () => {
      await voice.start();
    });
    expect(voice.status).toBe('connecting');
  },
);
it('cancels the hangup deadline after server confirmation', async () => {
  await act(async () => {
    await voice.end();
  });
  const signal = ends()[0][3] as AbortSignal;
  expect(signal).toBeDefined();
  expect(signal.aborted).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20000);
  });
  expect(signal.aborted).toBe(false);
  expect(voice.status).toBe('idle');
  expect(voice.error).toBe('');
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(ends()).toHaveLength(1);
});
