import { expect, it } from 'vitest';
import { createEmptyScenario } from '../project/createProject';
import type { CombatReceiptEntry } from '../combat/receipt/combatReceipt';
import { findOutputWindow, indexOutputWindow } from './outputWindow';
import { createTimelineSampleScenario } from '../../ui/timeline/timelineSampleScenario';

function hit(
  frame: number,
  value: number,
  data: CombatReceiptEntry['data'] = {},
  targetId = 'enemy',
): CombatReceiptEntry {
  return {
    sequence: 0,
    frame,
    time: frame / 30,
    event: 'DamageApplied',
    sourceId: 'operator',
    targetId,
    data: { value, actualDamage: value, damageType: 'heat', ...data },
  };
}
const sequence = (entries: CombatReceiptEntry[]) =>
  entries.map((e, sequence) => ({ ...e, sequence }));
const scenario = createEmptyScenario('s', 's');
it('对照逐帧穷举，包括同帧多敌、多段、零伤害、末帧与半开右界', () => {
  const entries = sequence(
    Array.from({ length: 97 }, (_, i) =>
      hit(Math.floor((i * i) / 41), i % 9, { actualDamage: i % 3 }, 'enemy:' + (i % 2)),
    ),
  );
  const index = indexOutputWindow(entries, scenario, 230);
  for (const metric of ['value', 'actualDamage'] as const)
    for (const width of [1, 2, 7, 30, 150, 231]) {
      const all = Array.from({ length: 232 - width }, (_, start) =>
        entries
          .filter(e => e.frame >= start && e.frame < start + width)
          .reduce((s, e) => s + Number(e.data![metric]), 0),
      );
      const best = Math.max(...all);
      const r = findOutputWindow(index, width, metric)!;
      expect([r.startFrame, r.total, r.dps]).toEqual([
        all.indexOf(best),
        best,
        (best * 30) / width,
      ]);
      expect(r.hits.reduce((s, h) => s + h[metric], 0)).toBe(best);
      expect([...r.byOperator.values()].reduce((a, b) => a + b, 0)).toBe(best);
    }
});
it('保留有限回执的低位，超长窗口和零宽窗口不产生结果', () => {
  const index = indexOutputWindow(sequence([hit(0, 1e20), hit(2, 1e20), hit(3, 1)]), scenario, 3);
  expect(findOutputWindow(index, 2)?.startFrame).toBe(2);
  for (const width of [0, 5, NaN, 1.5]) expect(findOutputWindow(index, width)).toBeNull();
  expect(findOutputWindow(indexOutputWindow([], scenario, 4), 1)).toMatchObject({
    startFrame: 0,
    total: 0,
    hits: [],
  });
});
it('按实际起手归属延迟命中和持续伤害，保留无法归属的独立反应', () => {
  const s = createTimelineSampleScenario();
  const track = s.tracks[1]!;
  const cast = track.skillCasts[0]!;
  const action = { kind: 'action' as const, ownerId: track.id, actionId: cast.id };
  const buff = { kind: 'buff' as const, ownerId: 'enemy', instanceId: 1 };
  const entries = sequence([
    {
      frame: 1,
      time: 1 / 30,
      sequence: 0,
      event: 'SkillStarted',
      sourceId: track.id,
      data: { castId: cast.id },
    },
    {
      frame: 1,
      time: 1 / 30,
      sequence: 0,
      event: 'BuffApplied',
      subject: buff,
      producedBy: action,
      sourceId: track.id,
      targetId: 'enemy',
      data: { buffId: 'dot', instanceId: 1, enabled: true, layers: 1 },
    },
    { ...hit(2, 100, { castId: cast.id }), sourceId: track.id },
    hit(2, 20, {}, 'enemy:2'),
    { ...hit(6, 40), producedBy: buff },
    hit(6, 999, {}, 'operator'),
  ]);
  const r = findOutputWindow(indexOutputWindow(entries, s, 7), 3)!;
  expect(r).toMatchObject({ startFrame: 0, endExclusive: 3, total: 120, castDamage: 140 });
  expect(r.bySkill.get(cast.source.kind === 'operatorSkill' ? cast.source.skillKey : '')).toBe(100);
  expect(r.bySkill.get(undefined)).toBe(20);
  expect(r.coverage.map(c => c.hits)).toEqual([1]);
});
it('同帧结束、禁用、恢复、叠层与攻击快照独立保留', () => {
  const state = (
    frame: number,
    event: string,
    data: CombatReceiptEntry['data'],
  ): CombatReceiptEntry => ({
    frame,
    time: frame / 30,
    sequence: 0,
    event,
    targetId: 'operator',
    sourceId: 'operator',
    data: { buffId: 'a', instanceId: 1, layers: 1, enabled: true, ...data },
  });
  const modifier = {
    kind: 'attribute' as const,
    attribute: 'Atk',
    slot: 'addition' as const,
    value: 15,
    side: 'attacker' as const,
    buffId: 'a',
    sourceId: 'operator',
  };
  const entries = sequence([
    state(0, 'BuffApplied', {}),
    hit(1, 5),
    state(1, 'BuffStackChanged', { layers: 2 }),
    hit(1, 7),
    state(1, 'BuffEnabledChanged', { enabled: false }),
    hit(1, 9),
    state(1, 'BuffEnabledChanged', { enabled: true }),
    hit(2, 5),
    state(2, 'BuffFinished', {}),
    {
      ...hit(2, 15, { usesAttackSnapshot: true, attack: 115, currentAttack: 100 }),
      appliedDamageModifiers: [modifier],
    },
  ]);
  const r = findOutputWindow(indexOutputWindow(entries, scenario, 2), 3)!;
  expect(r.hits.map(h => h.states.map(s => s.layers))).toEqual([[1], [2], [], [2], []]);
  expect(r.hits.at(-1)!.entry.appliedDamageModifiers).toEqual([modifier]);
  expect(r.coverage.map(s => s.hits)).toEqual([3]);
});
it('区分结算量和实际扣血，只在已发布的统计范围内选窗', () => {
  const s = createEmptyScenario('s', 's');
  s.battle.simulationRange = { startFrame: 3 };
  const idx = indexOutputWindow(
    sequence([hit(0, 500), hit(3, 100, { actualDamage: 1 }), hit(9, 9)]),
    s,
    9,
  );
  expect(findOutputWindow(idx, 1)).toMatchObject({ startFrame: 3, total: 100 });
  expect(findOutputWindow(idx, 1, 'actualDamage')).toMatchObject({ startFrame: 9, total: 9 });
});
