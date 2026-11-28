// PC HUD. Sample at half the 1280×720 reference size to preserve the thin squad bars.
export const HUD_WIDTH = 640;
export const HUD_HEIGHT = 360;
export const SAMPLE_HZ = 5;
export type BarState = 'ready' | 'cooldown' | 'unknown';
export interface HudSample {
  time: number;
  boss: boolean;
  icon?: boolean;
  bars: BarState[];
}
export type Observation =
  { time: number; kind: 'boss' | 'icon' } | { time: number; kind: 'combo'; slot: number };

export function readHud(pixels: Uint8ClampedArray, time: number): HudSample {
  function longest(
    x: number,
    y: number,
    width: number,
    match: (r: number, g: number, b: number) => boolean,
  ) {
    let run = 0,
      best = 0;
    for (let col = x; col < x + width; col++) {
      const idx = (y * HUD_WIDTH + col) * 4;
      run = match(pixels[idx]!, pixels[idx + 1]!, pixels[idx + 2]!) ? run + 1 : 0;
      best = Math.max(best, run);
    }
    return best;
  }
  const pink = (r: number, g: number, b: number) =>
    r >= 185 && r - g > 85 && b - g >= 9 && b - g < 85 && b < 170;
  const light = (r: number, g: number, b: number) =>
    r >= 227 && g >= 178 && b >= 178 && Math.abs(g - b) < 32;
  const gray = (r: number, g: number, b: number) =>
    r >= 140 &&
    r <= 213 &&
    g >= 127 &&
    g <= 184 &&
    b >= 124 &&
    b <= 187 &&
    Math.abs(g - b) < 22 &&
    r >= g - 9;
  let boss = false;
  for (let y = 3; y < 50 && !boss; y++) boss = longest(185, y, 275, pink) >= 38;
  const bars: BarState[] = [];
  for (let slot = 0; slot < 4; slot++) {
    const x = 14 + 40 * slot;
    let white = 0,
      dim = 0;
    for (let y = 328; y <= 330; y++) {
      white = Math.max(white, longest(x, y, 28, light));
      dim = Math.max(dim, longest(x, y, 28, gray));
    }
    bars.push(white >= 15 ? 'ready' : dim >= 15 ? 'cooldown' : 'unknown');
  }
  return { time, boss, bars };
}

export function findObservations(samples: readonly HudSample[]): Observation[] {
  const events: Observation[] = [];
  let lastBoss = false,
    lastIcon = false;
  const armed = [false, false, false, false];
  for (let n = 1; n < samples.length; n++) {
    const prev = samples[n - 1]!,
      now = samples[n]!;
    if (prev.boss === now.boss) {
      if (now.boss && !lastBoss) events.push({ time: prev.time, kind: 'boss' });
      lastBoss = now.boss;
    }
    if (prev.icon === now.icon) {
      if (now.icon && !lastIcon) events.push({ time: prev.time, kind: 'icon' });
      lastIcon = !!now.icon;
    }
    for (let slot = 0; slot < 4; slot++) {
      const bar = now.bars[slot];
      if (bar !== prev.bars[slot]) continue;
      if (armed[slot] && bar === 'cooldown') events.push({ time: prev.time, kind: 'combo', slot });
      armed[slot] = bar === 'ready';
    }
  }
  return events;
}

// Screen-relative fixed icon patches, independently calibrated on the user's video.
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const fullFrame: Region = { x: 0, y: 0, w: 1, h: 1 };
export function samplePatch(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  region: Region,
) {
  ctx.drawImage(
    video,
    region.x * video.videoWidth,
    region.y * video.videoHeight,
    region.w * video.videoWidth,
    region.h * video.videoHeight,
    0,
    0,
    20,
    20,
  );
  return ctx.getImageData(0, 0, 20, 20).data;
}
export function matchesPatch(reference: Uint8ClampedArray, current: Uint8ClampedArray) {
  if (!reference.length || reference.length !== current.length || reference.length % 4 !== 0)
    return false;
  let meanA = 0,
    meanB = 0;
  for (let i = 0; i < reference.length; i += 4) {
    meanA += reference[i]! + reference[i + 1]! + reference[i + 2]!;
    meanB += current[i]! + current[i + 1]! + current[i + 2]!;
  }
  const size = reference.length * 0.75;
  meanA /= size;
  meanB /= size;
  let cross = 0,
    aa = 0,
    bb = 0,
    dist = 0;
  for (let i = 0; i < reference.length; i += 4)
    for (let c = 0; c < 3; c++) {
      const a = reference[i + c]! - meanA,
        b = current[i + c]! - meanB;
      cross += a * b;
      aa += a * a;
      bb += b * b;
      dist += Math.abs(reference[i + c]! - current[i + c]!);
    }
  return (
    aa / size >= 36 && bb / size >= 36 && cross >= 0.84 * Math.sqrt(aa * bb) && dist / size < 35
  );
}
