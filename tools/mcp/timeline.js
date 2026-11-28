import { decisionStates } from '../../src/core/projection/decisionStates';
import { adviseNextSkill } from '../../src/application/simulation/stateSkillAdvice';
import { indexOutputWindow, findOutputWindow } from '../../src/core/projection/outputWindow';
import { createEmptyProject } from '../../src/core/project/createProject';
import {
  parseProjectDocument,
  serializeProjectDocument,
} from '../../src/core/project/serialization';
import { validateProjectWithGameData } from '../../src/core/project/definitionValidation';
import {
  createProjectGameDataIndex,
  getProjectDefinitionLibrary,
} from '../../src/core/project/projectDefinitionLibrary';
import { createProjectGameDataRepository } from '../../src/data/projectGameDataRepository';
import { createDefaultOperatorInstance } from '../../src/application/editor/loadoutBuildFactory';
import { assertScenarioEditAllowed } from '../../src/application/editor/scenarioEditConstraints';
import { createEditorSimulationService } from '../../src/application/simulation/editorSimulationService';
import { projectSkillCastActualStartFrames } from '../../src/core/projection/timelineDisplayTime';
import { projectTimelineDamageAnalysis } from '../../src/ui/timeline/results/timelineDamageAnalysis';
import {
  setTrackOperator,
  removeSkillCasts,
} from '../../src/ui/timeline/interaction/timelineDocumentCommands';
import {
  placeLibrarySkillGroup,
  groupPlacedSkillSequence,
} from '../../src/ui/timeline/interaction/placeSkillGroup';
import { SkillPlacementTransaction } from '../../src/ui/timeline/interaction/skillPlacementTransaction';
import operatorText from '../../src/i18n/game-locales/zh/operators.json';

export function parseProject(text) {
  const result = parseProjectDocument(text);
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result.value;
}

export function inspectProject(project) {
  return {
    fps: project.fps,
    activeScenarioId: project.activeScenarioId,
    scenarios: project.scenarios.map(
      ({
        id,
        name,
        tracks,
        battle,
        markers,
        level,
        connections,
        mechanics,
        globalConfig,
        inheritance,
      }) => ({
        id,
        name,
        battle,
        markers,
        level,
        connections,
        mechanics,
        globalConfig,
        inheritance,
        tracks: tracks.map(
          track =>
            track && {
              id: track.id,
              operator: track.operator,
              weapon: track.weapon,
              gears: track.gears,
              initialState: track.initialState,
              casts: track.skillCasts.map(({ id, source, placement, presentation }) => ({
                id,
                source,
                placement,
                disabled: !!presentation?.disabled,
                locked: !!presentation?.locked,
              })),
            },
        ),
      }),
    ),
  };
}

export async function catalog(query, project) {
  const { operatorDefinitions } = await import('../../src/data/operators');
  const overrides = Object.values(project?.definitionLibrary?.operators ?? {});
  const operators = [...operatorDefinitions, ...overrides.map(entry => entry.definition)];
  const names = new Map(overrides.map(entry => [entry.definition.slug, entry.name]));
  const rows = operators.map(operator => ({
    operator,
    name: names.get(operator.slug) ?? operatorText[operator.slug]?.name ?? operator.slug,
  }));
  if (!query) return rows.map(({ operator, name }) => ({ slug: operator.slug, name }));
  const found = rows.filter(
    ({ operator, name }) => operator.slug.includes(query.toLowerCase()) || name.includes(query),
  );
  return found.map(({ operator, name }) => ({
    slug: operator.slug,
    name,
    groups: operator.skillGroups.map(group => ({
      key: group.key,
      name: operatorText[operator.slug]?.combatSkills?.[group.key]?.name,
      skillKeys: group.skillIds,
      variants: group.variants?.map(v => ({ key: v.key, skillKeys: v.skillIds })),
    })),
  }));
}

export async function trial(request, base) {
  if (base && request.team) throw new Error('使用已有排轴时请保留原队伍，省略 team。');
  if (!base && !request.team)
    throw new Error('新排轴需要 team，请先调用 operator_catalog 查询干员。');
  if (base && request.durationFrames !== undefined)
    throw new Error('durationFrames 仅用于新排轴。');
  const project =
    base ?? createEmptyProject({ createdWith: 'Endaxis MCP', scenarioName: 'AI 排轴' });
  const original = project.scenarios.find(
    s => s.id === (request.scenarioId ?? project.activeScenarioId),
  );
  if (!original) throw new Error('方案 ID 不存在。');
  const data = await createProjectGameDataRepository({
    ...project,
    team: request.team?.map(operatorSlug => ({ operatorSlug })),
  });
  const index = createProjectGameDataIndex(data, getProjectDefinitionLibrary(project));
  const service = createEditorSimulationService(index);
  const planner = new SkillPlacementTransaction(service, () => 0);
  let scenario = structuredClone(original);
  if (request.durationFrames !== undefined) scenario.battle.durationFrames = request.durationFrames;
  for (const [slot, slug] of (request.team ?? []).entries()) {
    const operator = index.getOperator(slug);
    if (!operator) throw new Error('未找到干员 ' + slug);
    scenario = setTrackOperator(
      scenario,
      slot,
      createDefaultOperatorInstance(operator),
      'track:mcp:' + slot,
    );
  }
  function checkFrame(frame) {
    if (frame < -scenario.battle.prepFrames || frame > scenario.battle.durationFrames)
      throw new Error('帧超出方案时间范围：' + frame);
  }
  const casts = new Map(
    scenario.tracks.flatMap(track => (track?.skillCasts ?? []).map(c => [c.id, c])),
  );
  const used = new Set(casts.keys());
  let next = 1;
  const ids = {
    allocate(kind) {
      let id;
      do {
        id = kind + ':mcp:' + next++;
      } while (used.has(id));
      used.add(id);
      return id;
    },
  };
  const removals = new Set(request.removeCastIds ?? []);
  for (const id of removals) if (!casts.has(id)) throw new Error('找不到要移除的技能块 ' + id);
  for (const { castId, startFrame } of request.moves ?? []) {
    checkFrame(startFrame);
    const cast = casts.get(castId);
    if (!cast || removals.has(castId)) throw new Error('找不到要移动的技能块 ' + castId);
    if (cast.placement.afterCastId) throw new Error('连续组请移动组首 ' + castId);
    cast.placement = { startFrame };
  }
  scenario = removeSkillCasts(scenario, removals);
  const placementWarnings = [];
  for (const action of request.actions ?? []) {
    checkFrame(action.startFrame);
    const track = scenario.tracks[action.trackIndex];
    const operator = track?.operator && index.getOperator(track.operator.operatorSlug);
    if (!operator) throw new Error('轨道没有干员：' + action.trackIndex);
    const placed = placeLibrarySkillGroup({ ...action, scenario, operator, ids });
    const resolved = await planner.resolve(placed);
    if (!resolved) throw new Error('技能放置已取消');
    const castIds = resolved.skillCastIds ?? placed.skillCastIds;
    const group = operator.skillGroups.find(group => group.key === action.skillGroupKey);
    scenario =
      action.skillKey === undefined && group.operationType === 'basicAttack'
        ? groupPlacedSkillSequence(resolved.scenario, castIds)
        : resolved.scenario;
    if (resolved.incomplete)
      placementWarnings.push({
        action,
        castIds,
        reason: String(resolved.error ?? '技能链规划未完成'),
      });
  }
  assertScenarioEditAllowed(original, scenario);
  const candidate = {
    ...project,
    activeScenarioId: scenario.id,
    scenarios: project.scenarios.map(s => (s === original ? scenario : s)),
  };
  const valid = validateProjectWithGameData(candidate, data);
  if (!valid.ok) throw new Error(JSON.stringify(valid.issues));
  const end = scenario.battle.simulationRange?.endFrame ?? scenario.battle.durationFrames;
  const run = await service.simulate(scenario, end);
  const starts = projectSkillCastActualStartFrames(run.receiptEntries);
  const damage = projectTimelineDamageAnalysis(
    run.receiptEntries,
    scenario,
    i => scenario.tracks[i].operator.operatorSlug,
    type => type,
  );
  let outputWindow;
  if (request.windowSeconds !== undefined) {
    const frames = Math.round(request.windowSeconds * project.fps);
    const measure = request.windowMeasure ?? 'value';
    const result = findOutputWindow(
      indexOutputWindow(run.receiptEntries, scenario, run.frame),
      frames,
      measure,
    );
    if (!result) throw new Error('窗口长度超出已模拟的帧范围。');
    const breakdown = map => [...map].map(([id, damage]) => ({ id: id ?? null, damage }));
    outputWindow = {
      frames,
      measure,
      startFrame: result.startFrame,
      endExclusive: result.endExclusive,
      total: result.total,
      dps: result.dps,
      castDamageThroughSimulationEnd: result.castDamage,
      byOperator: breakdown(result.byOperator),
      bySkill: breakdown(result.bySkill),
      byType: breakdown(result.byType),
      coverage: result.coverage.map(({ state, hits }) => ({
        target: state.targetId,
        buff: state.buffId,
        hits,
        totalHits: result.hits.length,
      })),
      hits: result.hits.map(h => ({
        sequence: h.entry.sequence,
        frame: h.entry.frame,
        source: h.entry.sourceId,
        producedBy: h.entry.producedBy,
        target: h.targetId,
        castId: h.castId,
        castFrame: h.castFrame,
        skill: h.skillKey,
        type: h.damageType,
        value: h.value,
        actualDamage: h.actualDamage,
        usesAttackSnapshot: h.entry.data?.usesAttackSnapshot,
        modifiers: h.entry.appliedDamageModifiers ?? [],
        states: h.states.map(s => ({
          buff: s.buffId,
          host: s.targetId,
          source: s.sourceId,
          instance: s.instanceId,
          layers: s.layers,
        })),
      })),
    };
  }
  return {
    document: request.outputFile ? serializeProjectDocument(candidate, true) : undefined,
    report: {
      outputWindow,
      scenarioId: scenario.id,
      fps: project.fps,
      endFrame: run.frame,
      random: scenario.battle.random ?? { mode: 'expected', globalSeed: 0 },
      totalDamage: damage.totalDamage,
      rotationSeconds: damage.rotationSeconds,
      dps: damage.dps,
      byOperator: damage.byOperator,
      finalSp: run.finalResources.sp,
      casts: scenario.tracks.flatMap((track, trackIndex) =>
        (track?.skillCasts ?? []).map(c => ({
          id: c.id,
          trackIndex,
          source: c.source,
          placement: c.placement,
          disabled: !!c.presentation?.disabled,
          actualStartFrame: starts.get(c.id) ?? null,
        })),
      ),
      placementWarnings,
      availabilityDiagnostics: run.availabilityDiagnostics,
      executionDiagnostics: run.executionDiagnostics,
      comboWindowDiagnostics: run.comboWindowDiagnostics,
    },
  };
}

export async function stateAdvice(project, { scenarioId, stateId, occurrence = 1 }) {
  const scenario = project.scenarios.find(s => s.id === (scenarioId ?? project.activeScenarioId));
  if (!scenario) throw new Error('方案不存在。');
  const base = await createProjectGameDataRepository(project);
  const valid = validateProjectWithGameData(project, base);
  if (!valid.ok) throw new Error(JSON.stringify(valid.issues));
  const data = createProjectGameDataIndex(base, getProjectDefinitionLibrary(project));
  const service = createEditorSimulationService(data);
  const run = await service.simulate(
    scenario,
    scenario.battle.simulationRange?.endFrame ?? scenario.battle.durationFrames,
  );
  const states = decisionStates(run.receiptEntries, scenario, run.frame);
  if (!stateId) return { scenario: scenario.name, states };
  const state = states.find(s => s.id === stateId);
  if (!state) throw new Error('该状态未在此轴的模拟中出现。');
  return {
    state,
    occurrence,
    ...(await adviseNextSkill(scenario, run, state, occurrence - 1, data, service)),
  };
}
