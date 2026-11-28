import type { CombatReceiptEntry } from '../combat/receipt/combatReceipt';
import { runtimeTargetFromEntityId } from '../game-data/logicalAbilityEntity';
import { PROJECT_FPS, type ScenarioDocument } from '../project/schema';
import { CombatObjectOrigins } from './combatObjectOrigins';
import { projectBuffStateHistory, type BuffTimelineSegment } from './buffTimelineViz';
import { projectSkillCastActualStartFrames } from './timelineDisplayTime';

export type DamageMeasure = 'value' | 'actualDamage';

export interface WindowHit {
  entry: CombatReceiptEntry;
  value: number;
  actualDamage: number;
  castId?: string;
  operatorId?: string;
  skillKey?: string;
  castFrame?: number;
  targetId: string;
  damageType: string;
  states: readonly BuffTimelineSegment[];
}

export function indexOutputWindow(
  entries: readonly CombatReceiptEntry[],
  scenario: ScenarioDocument,
  endFrame: number,
  origins = new CombatObjectOrigins(entries),
) {
  const tracks = new Set<string>();
  const casts = new Map<string, { owner: string; skillKey: string }>();
  for (const track of scenario.tracks) {
    if (!track) continue;
    tracks.add(track.id);
    for (const { id, source } of track.skillCasts)
      casts.set(id, {
        owner: track.id,
        skillKey: source.kind === 'operatorSkill' ? source.skillKey : source.name,
      });
  }
  const starts = projectSkillCastActualStartFrames(entries);
  // 用回执序号处理同一帧内先命中后到期、禁用、刷新或叠层。模拟终点仍有效的实例没有关闭边界。
  const changes = projectBuffStateHistory(entries, endFrame)
    .filter(s => s.enabled)
    .flatMap(state => [
      { sequence: state.startSequence!, add: true, state },
      ...(state.endSequence === undefined
        ? []
        : [{ sequence: state.endSequence, add: false, state }]),
    ])
    .sort((a, b) => a.sequence - b.sequence || Number(a.add) - Number(b.add));
  const active = new Map<string, Set<BuffTimelineSegment>>();
  let cursor = 0;
  const hits: WindowHit[] = [];
  for (const entry of entries) {
    if (
      entry.event !== 'DamageApplied' ||
      !entry.targetId ||
      runtimeTargetFromEntityId(entry.targetId).kind !== 'enemy'
    )
      continue;
    const data = entry.data;
    if (
      !data ||
      typeof data.value !== 'number' ||
      !Number.isFinite(data.value) ||
      data.value < 0 ||
      typeof data.actualDamage !== 'number' ||
      !Number.isFinite(data.actualDamage) ||
      data.actualDamage < 0 ||
      typeof data.damageType !== 'string'
    )
      throw new Error('Invalid DamageApplied receipt #' + entry.sequence);
    while (cursor < changes.length && changes[cursor]!.sequence <= entry.sequence) {
      const { state, add } = changes[cursor++]!;
      let group = active.get(state.targetId);
      if (!group) {
        group = new Set();
        active.set(state.targetId, group);
      }
      if (add) group.add(state);
      else group.delete(state);
    }
    let castId =
      typeof data.castId === 'string' && casts.has(data.castId) ? data.castId : undefined;
    if (castId === undefined) {
      const trace = origins.findAncestor(
        origins.get({ kind: 'receipt', sequence: entry.sequence }),
        n => n.ref.kind === 'action' && casts.get(n.ref.actionId)?.owner === n.ref.ownerId,
        { relations: ['producedBy', 'originCast'], throughSequence: entry.sequence },
      );
      if (trace.status === 'found' && trace.node.ref.kind === 'action')
        castId = trace.node.ref.actionId;
    }
    const cast = castId === undefined ? undefined : casts.get(castId);
    const owner =
      cast?.owner ??
      (entry.sourceId &&
        origins.providerOperator(
          origins.get(runtimeTargetFromEntityId(entry.sourceId)),
          entry.sequence,
        ));
    const operatorId = owner && tracks.has(owner) ? owner : undefined;
    const hosts = new Set([entry.sourceId, operatorId, entry.targetId]);
    hits.push({
      entry,
      castId,
      castFrame: castId === undefined ? undefined : starts.get(castId),
      operatorId,
      skillKey: cast?.skillKey,
      targetId: entry.targetId,
      damageType: data.damageType,
      value: data.value,
      actualDamage: data.actualDamage,
      states: [...hosts].flatMap(host => (host ? [...(active.get(host) ?? [])] : [])),
    });
  }
  return {
    hits,
    firstFrame: scenario.battle.simulationRange?.startFrame ?? 0,
    endExclusive: endFrame + 1,
  };
}
export type OutputWindowIndex = ReturnType<typeof indexOutputWindow>;

// 双指针增减期间也保留二进制浮点回执的全部有效位。例如离开一个极大命中时，不能把仍在窗口的小命中一起减掉。
function exactUnits(value: number, bits: DataView) {
  if (value === 0) return 0n;
  bits.setFloat64(0, value);
  const word = bits.getBigUint64(0);
  const exponent = Number(word >> 52n);
  const fraction = word & ((1n << 52n) - 1n);
  return exponent === 0 ? fraction : ((1n << 52n) | fraction) << BigInt(exponent - 1);
}

export function findOutputWindow(
  index: OutputWindowIndex,
  width: number,
  measure: DamageMeasure = 'value',
) {
  const { hits, firstFrame, endExclusive } = index;
  if (!Number.isSafeInteger(width) || width < 1 || width > endExclusive - firstFrame) return null;
  const bits = new DataView(new ArrayBuffer(8));
  const units = hits.map(h => exactUnits(h[measure], bits));
  let left = 0,
    right = 0,
    sum = 0n,
    best = -1n,
    startFrame = firstFrame;
  while (left < hits.length && hits[left]!.entry.frame < firstFrame) left++;
  right = left;
  // 只有首次纳入新命中的最早起点可能改进非负总伤害；同分保留最早完整窗口。
  for (let start = firstFrame; start <= endExclusive - width;) {
    while (left < right && hits[left]!.entry.frame < start) sum -= units[left++]!;
    while (right < hits.length && hits[right]!.entry.frame < start + width) sum += units[right++]!;
    if (sum > best) {
      best = sum;
      startFrame = start;
    }
    if (right === hits.length) break;
    start = hits[right]!.entry.frame - width + 1;
  }
  const end = startFrame + width;
  const inside = (frame: number) => frame >= startFrame && frame < end;
  const selected = hits.filter(h => inside(h.entry.frame));
  const total = selected.reduce((sum, h) => sum + h[measure], 0);
  const castDamage = hits.reduce(
    (sum, h) => (h.castFrame !== undefined && inside(h.castFrame) ? sum + h[measure] : sum),
    0,
  );
  const byOperator = new Map<string | undefined, number>(),
    bySkill = new Map<string | undefined, number>(),
    byType = new Map<string, number>();
  const coverage = new Map<string, { state: BuffTimelineSegment; hits: number }>();
  for (const h of selected) {
    byOperator.set(h.operatorId, (byOperator.get(h.operatorId) ?? 0) + h[measure]);
    bySkill.set(h.skillKey, (bySkill.get(h.skillKey) ?? 0) + h[measure]);
    byType.set(h.damageType, (byType.get(h.damageType) ?? 0) + h[measure]);
    const counted = new Set<string>();
    for (const state of h.states) {
      const key = JSON.stringify([state.targetId, state.buffId]);
      if (counted.has(key)) continue;
      counted.add(key);
      const row = coverage.get(key);
      if (row) row.hits++;
      else coverage.set(key, { state, hits: 1 });
    }
  }
  return {
    startFrame,
    endExclusive: end,
    total,
    dps: (total * PROJECT_FPS) / width,
    castDamage,
    hits: selected,
    byOperator,
    bySkill,
    byType,
    coverage: [...coverage.values()].sort((a, b) => b.hits - a.hits),
  };
}
