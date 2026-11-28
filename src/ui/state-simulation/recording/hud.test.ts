import { expect, it } from 'vitest';
import { findObservations, matchesPatch, type BarState } from './hud';

it('要求连续两次观测，保持的提示只产生一个候选，消失后可再次出现', () => {
  const bars: BarState[] = [
    'ready',
    'ready',
    'cooldown',
    'ready',
    'ready',
    'cooldown',
    'cooldown',
    'cooldown',
    'unknown',
    'unknown',
    'cooldown',
    'cooldown',
  ];
  const samples = bars.map((b, i) => ({
    time: i / 5,
    boss: i === 0,
    icon: [1, 2, 3, 7, 8].includes(i),
    bars: [b],
  }));
  expect(findObservations(samples)).toEqual([
    { time: 0.2, kind: 'icon' },
    { time: 1, kind: 'combo', slot: 0 },
    { time: 1.4, kind: 'icon' },
  ]);
});
it('图标允许轻微亮度偏差，拒绝纯色、倒相和大小不匹配', () => {
  const icon = Uint8ClampedArray.from({ length: 1600 }, (_, i) =>
    i % 4 === 3 ? 255 : i % 8 < 4 ? 66 : 165,
  );
  expect(
    matchesPatch(
      icon,
      icon.map(x => x + 8),
    ),
  ).toBe(true);
  expect(
    matchesPatch(
      icon,
      icon.map(x => 255 - x),
    ),
  ).toBe(false);
  expect(matchesPatch(icon, icon.subarray(0, 20))).toBe(false);
  expect(matchesPatch(new Uint8ClampedArray(16), new Uint8ClampedArray(16))).toBe(false);
});
