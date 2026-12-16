// The guest polls MCI status and decides when to restart a finished track.
export function createMusicPlayer({
  baseUrl = '/assets/music', trackUrls = null, onEnded = null, AudioCtor = globalThis.Audio,
}: {baseUrl?: string, trackUrls?: Map<number, string> | null, onEnded?: ((track: number) => void) | null, AudioCtor?: typeof Audio} = {}) {
  const state = {
    track: 0, playing: false, paused: false, muted: false,
    musicVolume: 1, masterVolume: 1, playCount: 0,
  };
  let audio: HTMLAudioElement | null = null;
  let attempt = 0;
  let blocked = false;

  function applyVolume() {
    if (audio) audio.volume = state.muted ? 0 : state.masterVolume * state.musicVolume;
  }

  function start() {
    const id = ++attempt;
    blocked = false;
    state.playing = true;
    state.paused = false;
    // pause(), stop(), or another play() can invalidate a pending promise.
    function rejected() {
      if (id !== attempt) return;
      state.playing = false;
      blocked = true;
    }
    try {
      audio!.play()?.catch(rejected);
    } catch {
      rejected();
    }
  }

  function stop() {
    ++attempt;
    blocked = state.playing = state.paused = false;
    const old = audio;
    audio = null;
    old?.pause();
  }

  function resolveSrc(number: number) {
    if (trackUrls) return trackUrls.get(number) ?? null;
    return `${baseUrl}/${number}.mp3`;
  }

  function load(number: number) {
    const src = resolveSrc(number);
    if (!src) {
      if (number !== 0 && resolveSrc(0)) {
        load(0);
      } else {
        stop();
      }
      return;
    }
    const element = new AudioCtor(src);
    audio = element;
    element.addEventListener('ended', () => {
      if (audio !== element) return;
      stop();
      onEnded?.(state.track);
    });
    element.addEventListener('error', () => {
      if (audio !== element) return;
      // Some installs only have the duplicate 0.mp3. Try it at most once.
      const paused = state.paused;
      stop();
      if (number !== 0 && resolveSrc(0)) {
        state.paused = paused;
        load(0);
      }
    });
    applyVolume();
    if (!state.paused) start();
  }

  function level(value: number) {
    return Math.max(0, Math.min(1, Number(value) || 0));
  }

  return {
    play(track: number) {
      stop();
      state.track = track;
      ++state.playCount;
      load(track);
    },
    stop,
    pause() {
      if (!audio || state.paused) return;
      ++attempt;
      blocked = state.playing = false;
      state.paused = true;
      audio.pause();
    },
    resume() {
      if (audio && state.paused) start();
    },
    setMusicVolume(v: number) {
      state.musicVolume = level(v);
      applyVolume();
    },
    setMasterVolume(v: number) {
      state.masterVolume = level(v);
      applyVolume();
    },
    setMuted(m: boolean) {
      state.muted = Boolean(m);
      applyVolume();
    },
    unlock() {
      if (blocked) start();
    },
    getState() {
      return { ...state };
    },
  };
}
