import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVoice } from '../src/client/useVoice';

const api = vi.hoisted(() => vi.fn());
vi.mock('../src/client/api', () => ({ api, authHeaders: () => ({}) }));

let voice: ReturnType<typeof useVoice>;
let root: ReactTestRenderer;
const track = { stop: vi.fn(), enabled: true };

class FakePeer {
  connectionState = 'new';
  onconnectionstatechange?: () => void;
  channel = { close: vi.fn(), readyState: 'open' };
  createDataChannel() {
    return this.channel;
  }
  addTrack() {}
  async createOffer() {
    return { sdp: 'v=0 offer' };
  }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  close() {}
}

function Hook() {
  voice = useVoice('thread', () => {});
  return null;
}

describe('mute while the call is connecting', () => {
  let resolveGum: (stream: unknown) => void;
  let starting: Promise<void>;

  beforeEach(async () => {
    track.enabled = true;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('RTCPeerConnection', FakePeer);
    vi.stubGlobal('Audio', class {
      autoplay = false;
      srcObject = null;
      muted = false;
      pause() {}
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({}));
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((resolve) => {
            resolveGum = resolve;
          }),
      },
    });
    api.mockReset().mockImplementation(async (path: string) =>
      path === '/voice/calls'
        ? { id: 'call', sdp: 'v=0 answer m=audio' }
        : { endedAt: null },
    );
    await act(async () => {
      root = create(createElement(Hook));
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it('keeps the microphone silent when Mute is pressed before the stream arrives', async () => {
    await act(async () => {
      starting = voice.start();
    });
    expect(voice.status).toBe('connecting');

    await act(async () => {
      voice.toggleMute();
    });
    expect(voice.muted).toBe(true);

    await act(async () => {
      resolveGum({
        getTracks: () => [track],
        getAudioTracks: () => [track],
      });
      await starting;
    });

    expect(track.enabled).toBe(false);
  });

  it('leaves the microphone live when Mute is pressed twice before the stream arrives', async () => {
    await act(async () => {
      starting = voice.start();
    });

    await act(async () => {
      voice.toggleMute();
      voice.toggleMute();
    });
    expect(voice.muted).toBe(false);

    await act(async () => {
      resolveGum({
        getTracks: () => [track],
        getAudioTracks: () => [track],
      });
      await starting;
    });

    expect(track.enabled).toBe(true);
  });

  it('starts unmuted even if the previous call ended while muted', async () => {
    await act(async () => {
      starting = voice.start();
      resolveGum({ getTracks: () => [track], getAudioTracks: () => [track] });
      await starting;
    });
    await act(async () => {
      voice.toggleMute();
    });
    expect(track.enabled).toBe(false);

    await act(async () => {
      await voice.end();
    });
    track.enabled = true;

    await act(async () => {
      starting = voice.start();
      resolveGum({ getTracks: () => [track], getAudioTracks: () => [track] });
      await starting;
    });

    expect(voice.muted).toBe(false);
    expect(track.enabled).toBe(true);
  });
});
