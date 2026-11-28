import { expect, it } from 'vitest';
import type { CombatReceiptEntry } from '../combat/receipt/combatReceipt';
import { createEmptyScenario } from '../project/createProject';
import { decisionStates } from './decisionStates';
import { firstScenarioEnemy } from '../project/level';

it('读取真实叠层并按宿主拆分，在同帧结束或失效的状态不能触发下一帧操作', () => {
  const scenario = createEmptyScenario('test', 'test');
  const enemy = firstScenarioEnemy(scenario);
  scenario.level = { kind: 'multiEnemies', enemies: [enemy, { ...enemy, id: 'other' }] };
  function receipt(
    sequence: number,
    frame: number,
    targetId: string,
    event: CombatReceiptEntry['event'],
    data: Record<string, number | string | boolean> = {},
  ): CombatReceiptEntry {
    return {
      sequence,
      frame,
      time: frame / 30,
      event,
      targetId,
      data: { buffId: 'test', instanceId: 1, layers: 1, displayCount: 99, enabled: true, ...data },
    };
  }
  const entries = [
    receipt(0, 0, enemy.id, 'BuffApplied'),
    receipt(1, 3, 'other', 'BuffApplied'),
    receipt(2, 3, 'other', 'BuffFinished'),
    receipt(3, 5, enemy.id, 'BuffStackChanged', { layers: 2 }),
    receipt(4, 8, enemy.id, 'BuffEnabledChanged', { enabled: false }),
    receipt(5, 12, enemy.id, 'BuffEnabledChanged'),
    receipt(6, 15, enemy.id, 'BuffFinished'),
  ];
  const states = decisionStates(entries, scenario, 20);
  expect(states.map(s => [s.owner, s.layers, s.intervals])).toEqual([
    [enemy.id, 1, [{ start: 0, endExclusive: 5 }]],
    [
      enemy.id,
      2,
      [
        { start: 5, endExclusive: 8 },
        { start: 12, endExclusive: 15 },
      ],
    ],
  ]);
  expect(decisionStates(entries, scenario, 20, 14)).toEqual([]);
});
