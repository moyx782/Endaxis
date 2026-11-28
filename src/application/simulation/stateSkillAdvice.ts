import type { GameDataRepository } from '../../core/game-data/gameDataRepository';
import type { ScenarioDocument, TrackIndex } from '../../core/project/schema';
import { runtimeTargetFromEntityId } from '../../core/game-data/logicalAbilityEntity';
import { decisionStates, type DecisionState } from '../../core/projection/decisionStates';
import { getSkillCastPlacementChains } from '../../core/project/skillCastPlacement';
import { projectSkillCastActualStartFrames } from '../../core/projection/timelineDisplayTime';
import { listSkillGroupLibraryPlacements } from '../editor/skillGroupPlacement';
import { assertScenarioEditAllowed } from '../editor/scenarioEditConstraints';
import { placeSkillGroup } from '../../ui/timeline/interaction/placeSkillGroup';
import type { ScenarioSimulationRun, ScenarioSimulationService } from './scenarioSimulationService';

export interface StateAction {
  trackId: string;
  group: string;
  skill: string;
  frame: number;
  castId: string;
  variantKey?: string;
  originalFrame?: number;
}

type Warning = { reason: string; input: string; frame: number };
export interface SkillTrial extends StateAction {
  damage: number | null;
  gain: number | null;
  issues: Warning[];
}
function warnings(run: ScenarioSimulationRun) {
  const result: Warning[] = [];
  for (const d of [
    ...run.availabilityDiagnostics,
    ...run.executionDiagnostics,
    ...run.comboWindowDiagnostics,
  ]) {
    const ids = d.receiptSequences
      .map(i => run.receiptHistory.get(i)?.data?.castId)
      .filter((id): id is string => typeof id === 'string');
    for (const reason of d.reasons)
      for (const input of new Set(ids.length ? ids : [JSON.stringify([d.sourceId, d.skillId])]))
        result.push({ reason, input, frame: d.frame });
  }
  for (const e of run.receiptEntries) {
    let reason: string | undefined;
    if (e.event === 'SkillInputGroupBlocked') reason = 'skillGroupInterrupted';
    if (e.event === 'SkillInputProcessed' && e.data?.accepted === false) reason = 'inputRejected';
    if (e.event === 'ComboWindowUnavailableAtStart' && e.data?.triggerNotModeled === true)
      reason = 'unverifiedCombo';
    if (reason)
      result.push({ reason, input: String(e.data?.castId ?? e.sourceId), frame: e.frame });
  }
  return result;
}
function additionalWarnings(base: Warning[], trial: Warning[]) {
  const key = (w: Warning) => JSON.stringify([w.input, w.reason]);
  const counts = new Map<string, number>();
  for (const w of base) counts.set(key(w), (counts.get(key(w)) ?? 0) + 1);
  return trial.filter(w => {
    const left = counts.get(key(w)) ?? 0;
    if (!left) return true;
    counts.set(key(w), left - 1);
    return false;
  });
}
function damage(run: ScenarioSimulationRun, first: number) {
  let total = 0;
  for (const e of run.receiptEntries)
    if (
      e.event === 'DamageApplied' &&
      e.frame >= first &&
      e.targetId &&
      runtimeTargetFromEntityId(e.targetId).kind === 'enemy' &&
      typeof e.data?.value === 'number'
    )
      total += e.data.value;
  return total;
}

/** Materialize the exact input tested by the simulator, leaving the source scenario intact. */
export function applyStateAction(
  scenario: ScenarioDocument,
  action: StateAction,
  repository: Pick<GameDataRepository, 'getOperator'>,
) {
  const index = scenario.tracks.findIndex(track => track?.id === action.trackId) as TrackIndex;
  const track = scenario.tracks[index];
  const operator = track?.operator && repository.getOperator(track.operator.operatorSlug);
  if (!track || !operator) throw new Error('Unknown operator for state action');
  let candidate: ScenarioDocument;
  if (action.originalFrame !== undefined) {
    const tracks = [...scenario.tracks] as ScenarioDocument['tracks'];
    tracks[index] = {
      ...track,
      skillCasts: track.skillCasts.map(cast =>
        cast.id === action.castId ? { ...cast, placement: { startFrame: action.frame } } : cast,
      ),
    };
    candidate = { ...scenario, tracks };
  } else {
    candidate = placeSkillGroup({
      scenario,
      operator,
      trackIndex: index,
      skillGroupKey: action.group,
      skillKey: action.skill,
      variantKey: action.variantKey,
      startFrame: action.frame,
      ids: { allocate: () => action.castId },
    }).scenario;
  }
  assertScenarioEditAllowed(scenario, candidate);
  return candidate;
}

/** 在真实状态出现后追加一次操作；其他输入、构筑、敌人、随机配置和比较终点相同。 */
export async function adviseNextSkill(
  scenario: ScenarioDocument,
  baseline: ScenarioSimulationRun,
  state: DecisionState,
  occurrence: number,
  repository: Pick<GameDataRepository, 'getOperator'>,
  service: Pick<ScenarioSimulationService, 'simulate'>,
  progress?: (done: number, total: number) => void,
  signal?: AbortSignal,
) {
  const interval = state.intervals[occurrence];
  if (!interval) throw new Error('Unknown state occurrence');
  const first = Math.max(interval.start + 1, scenario.inheritance?.frame ?? 0);
  const opportunities = new Set([first]);
  for (const e of baseline.receiptEntries) {
    if (
      e.event === 'SkillOperableBoundaryReached' &&
      e.frame + 1 > first &&
      e.frame + 1 < interval.endExclusive
    )
      opportunities.add(e.frame + 1);
  }
  const inputFrames = [...opportunities].sort((a, b) => a - b);
  const baseWarnings = warnings(baseline);
  const baselineDamage = damage(baseline, first);
  const baseStarts = projectSkillCastActualStartFrames(baseline.receiptEntries);
  const occupied = new Set(scenario.tracks.flatMap(t => t?.skillCasts.map(c => c.id) ?? []));
  let trialId = 'skillCast:state-trial';
  while (occupied.has(trialId)) trialId += ':new';
  const candidates = scenario.tracks.flatMap((track, i) => {
    const op = track?.operator && repository.getOperator(track.operator.operatorSlug);
    if (!op || !track) return [];
    return op.skillGroups.flatMap(group => {
      if (!['basicAttack', 'battleSkill', 'comboSkill', 'ultimate'].includes(group.key)) return [];
      const keys = new Map<string, string | undefined>();
      for (const p of listSkillGroupLibraryPlacements(group, op))
        if (p.skills[0]) keys.set(p.skills[0].key, p.variantKey);
      if (state.kind === 'combo' && state.owner === track.id && group.skillIds.includes(state.key))
        keys.set(state.key, undefined);
      return [...keys].map(([skill, variantKey]) => ({
        trackId: track.id,
        trackIndex: i as TrackIndex,
        group: group.key,
        skill,
        variantKey,
      }));
    });
  });
  const results: SkillTrial[] = [];
  let done = 0;
  progress?.(0, candidates.length);
  for (const c of candidates) {
    const track = scenario.tracks[c.trackIndex]!;
    const planned = getSkillCastPlacementChains(track.skillCasts)
      .flatMap(chain =>
        chain.casts.flatMap(cast => {
          const originalFrame = baseStarts.get(cast.id) ?? cast.placement.startFrame;
          if (
            cast.presentation?.disabled ||
            originalFrame === undefined ||
            originalFrame < first ||
            originalFrame > baseline.frame ||
            cast.source.kind !== 'operatorSkill' ||
            cast.source.skillKey !== c.skill
          )
            return [];
          return [
            { cast, originalFrame, fixed: chain.casts.length > 1 || !!cast.presentation?.locked },
          ];
        }),
      )
      .sort((a, b) => a.originalFrame - b.originalFrame)[0];
    const testedId = planned?.cast.id ?? trialId;
    let firstAttempt: SkillTrial | undefined;
    for (const frame of inputFrames) {
      signal?.throwIfAborted();
      if (planned && frame > planned.originalFrame) break;
      const action = {
        trackId: c.trackId,
        group: c.group,
        skill: c.skill,
        frame,
        castId: testedId,
        variantKey: c.variantKey,
        originalFrame: planned?.originalFrame,
      };
      if (planned?.fixed) {
        firstAttempt = {
          ...action,
          damage: null,
          gain: null,
          issues: [{ reason: 'fixedCast', input: testedId, frame }],
        };
        break;
      }
      const candidate = applyStateAction(scenario, action, repository);
      const run = await service.simulate(candidate, baseline.frame, signal);
      const trialWarnings = warnings(run);
      const issues = additionalWarnings(
        baseWarnings.filter(w => w.input !== testedId),
        trialWarnings,
      );

      const starts = projectSkillCastActualStartFrames(run.receiptEntries);
      if (starts.get(testedId) !== frame)
        issues.push({ reason: 'didNotStart', input: testedId, frame });
      for (const [id, originalFrame] of baseStarts)
        if (occupied.has(id) && !starts.has(id))
          issues.push({ reason: 'lostOriginalCast', input: id, frame: originalFrame });
      if (!issues.length) {
        // 自动切换或准备阶段可能改变此前的状态；只使用本候选输入之前的回执再次确认条件。
        const prefix = run.receiptEntries.filter(e => e.frame < frame);
        const confirmed = decisionStates(prefix, candidate, frame).find(s => s.id === state.id);
        if (!confirmed?.intervals.some(i => i.start < frame && i.endExclusive > frame))
          issues.push({ reason: 'stateChanged', input: testedId, frame });
      }
      const total = damage(run, first);
      const row = { ...action, damage: total, gain: total - baselineDamage, issues };
      firstAttempt ??= row;
      if (!issues.length) {
        firstAttempt = row;
        break;
      }
    }
    if (firstAttempt) results.push(firstAttempt);
    progress?.(++done, candidates.length);
  }
  results.sort(
    (a, b) =>
      Number(!!a.issues.length) - Number(!!b.issues.length) ||
      (b.gain ?? -Infinity) - (a.gain ?? -Infinity) ||
      a.frame - b.frame,
  );
  const recommendation =
    results.find(r => !r.issues.length && r.gain !== null && r.gain > 0) ?? null;
  const best = recommendation?.damage ?? baselineDamage;
  return {
    baselineDamage,
    baselineWarnings: baseWarnings.length,
    endFrame: baseline.frame,
    decisionFrame: first,
    recommendation,
    results: results.map(r => ({
      ...r,
      lossVsBest: r.damage !== null && !r.issues.length ? best - r.damage : null,
      lossPercent:
        r.damage !== null && !r.issues.length && best > 0 ? (100 * (best - r.damage)) / best : null,
    })),
  };
}
