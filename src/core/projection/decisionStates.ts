// 可在一帧结束时观察到的条件。动作在后续输入机会提交，不用这次动作制造的状态触发它自己。
import type { CombatReceiptEntry } from '../combat/receipt/combatReceipt';
import { levelEnemies } from '../project/level';
import type { ScenarioDocument } from '../project/schema';
import { projectBuffStateHistory } from './buffTimelineViz';
import { projectComboWindowTimelineViz } from './comboWindowTimelineViz';
import { projectPoiseBrokenSegments } from './poiseCurves';

export interface DecisionState {
  id: string;
  kind: 'buff' | 'combo' | 'broken';
  owner: string;
  key: string;
  layers: number;
  intervals: { start: number; endExclusive: number }[];
}

export function decisionStates(
  entries: readonly CombatReceiptEntry[],
  scenario: ScenarioDocument,
  endFrame: number,
  afterFrame = 0,
) {
  const states = new Map<string, DecisionState>();
  const end = endFrame + 1;
  const first = Math.max(
    afterFrame,
    0,
    scenario.battle.simulationRange?.startFrame ?? 0,
    scenario.inheritance?.frame ?? 0,
  );
  function add(
    kind: DecisionState['kind'],
    owner: string,
    key: string,
    layers: number,
    start: number,
    until: number,
  ) {
    start = Math.max(start, first);
    until = Math.min(until, end);
    if (start >= until) return;
    const id = JSON.stringify([kind, owner, key, layers]);
    let state = states.get(id);
    if (!state) {
      state = { id, kind, owner, key, layers, intervals: [] };
      states.set(id, state);
    }
    state.intervals.push({ start, endExclusive: until });
  }
  for (const c of projectComboWindowTimelineViz(entries, end)) {
    if (!c.locked) add('combo', c.operatorId, c.nextSkillKey, 0, c.startFrame, c.endFrame);
  }
  const enemies = levelEnemies(scenario.level).map(e => e.id);
  for (const target of enemies)
    for (const p of projectPoiseBrokenSegments(entries, end, target))
      add('broken', target, '', 0, p.startFrame, p.endFrame);
  const hosts = new Set([...enemies, ...scenario.tracks.flatMap(t => (t ? [t.id] : []))]);
  for (const b of projectBuffStateHistory(entries, end))
    if (b.enabled && hosts.has(b.targetId))
      add('buff', b.targetId, b.buffId, b.enhanceCount, b.startFrame, b.endFrame);
  for (const state of states.values()) {
    const merged: DecisionState['intervals'] = [];
    for (const interval of state.intervals.sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      if (last && interval.start <= last.endExclusive)
        last.endExclusive = Math.max(last.endExclusive, interval.endExclusive);
      else merged.push({ ...interval });
    }
    state.intervals = merged.filter(i => i.start + 1 < i.endExclusive);
  }
  return [...states.values()].filter(s => s.intervals.length);
}
