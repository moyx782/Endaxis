import {
  readHud,
  findObservations,
  HUD_WIDTH,
  HUD_HEIGHT,
  SAMPLE_HZ,
  type HudSample,
  samplePatch,
  matchesPatch,
  type Region,
} from './hud';

function waitForMedia(
  video: HTMLVideoElement,
  event: string,
  signal: AbortSignal,
  start: () => void,
) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', fail);
      signal.removeEventListener('abort', abort);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error('decode'));
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timeout = setTimeout(fail, 15000);
    video.addEventListener(event, ready);
    video.addEventListener('error', fail);
    signal.addEventListener('abort', abort, { once: true });
    try {
      start();
    } catch {
      fail();
    }
  });
}

/** Seek a separate decoder so reviewing the footage cannot disturb sampling. */
export async function scanVideo(
  url: string,
  start: number,
  end: number,
  crop: Region,
  pc: boolean,
  icon: { region: Region; pixels: Uint8ClampedArray } | undefined,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  const reader = document.createElement('video');
  reader.muted = true;
  reader.playsInline = true;
  reader.preload = 'auto';
  const canvas = document.createElement('canvas');
  canvas.width = HUD_WIDTH;
  canvas.height = HUD_HEIGHT;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('decode');
  try {
    await waitForMedia(reader, 'loadeddata', signal, () => {
      reader.src = url;
      reader.load();
    });
    const samples: HudSample[] = [];
    for (let tick = 0; start + tick / SAMPLE_HZ < end; tick++) {
      const time = start + tick / SAMPLE_HZ;
      if (time !== reader.currentTime)
        await waitForMedia(reader, 'seeked', signal, () => {
          reader.currentTime = time;
        });
      signal.throwIfAborted();
      const sample: HudSample = { time, boss: false, bars: [] };
      if (pc) {
        ctx.drawImage(
          reader,
          reader.videoWidth * crop.x,
          reader.videoHeight * crop.y,
          reader.videoWidth * crop.w,
          reader.videoHeight * crop.h,
          0,
          0,
          HUD_WIDTH,
          HUD_HEIGHT,
        );
        Object.assign(sample, readHud(ctx.getImageData(0, 0, HUD_WIDTH, HUD_HEIGHT).data, time));
      }
      if (icon) sample.icon = matchesPatch(icon.pixels, samplePatch(ctx, reader, icon.region));
      samples.push(sample);
      progress(Math.round((100 * (time - start)) / (end - start)));
    }
    return findObservations(samples);
  } finally {
    reader.removeAttribute('src');
    reader.load();
  }
}
