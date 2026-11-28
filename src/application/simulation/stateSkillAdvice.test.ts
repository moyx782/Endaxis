import { expect, it } from 'vitest';
import { createLowStarShareRegressionScenario } from './testSupport/publicShareRegressionFixture';
import { createEditorSimulationService } from './testSupport/editorSimulationService';
import { createScenarioSimulationService } from './createScenarioSimulationService';
import { gameDataRepository } from '../../data/gameDataRepository';
import { decisionStates } from '../../core/projection/decisionStates';
import { runtimeTargetFromEntityId } from '../../core/game-data/logicalAbilityEntity';
import { adviseNextSkill, applyStateAction } from './stateSkillAdvice';

it('按连携出现的次数决策，排除资源不足的高伤动作，并可在完整引擎复现所采纳的操作', async () => {
  const { scenario } = createLowStarShareRegressionScenario();
  const original = structuredClone(scenario);
  const service = createEditorSimulationService();
  const base = await service.simulate(scenario, scenario.battle.durationFrames);
  const states = decisionStates(base.receiptEntries, scenario, base.frame);
  const combo = states.find(s => s.kind === 'combo' && s.owner === 'public-share:chen-qianyu')!;
  expect(combo.intervals.map(i => i.start)).toEqual([263, 804]);
  expect(
    decisionStates(base.receiptEntries, scenario, base.frame, 312).find(s => s.id === combo.id)
      ?.intervals,
  ).toEqual(combo.intervals.slice(1));
  const report = await adviseNextSkill(scenario, base, combo, 0, gameDataRepository, service);
  expect(report.decisionFrame).toBe(264);
  const rec = report.recommendation!;
  expect(rec).toMatchObject({
    trackId: 'public-share:estella',
    group: 'basicAttack',
    frame: 264,
    issues: [],
  });
  expect(report.results.find(r => r.skill === combo.key)).toMatchObject({
    gain: 0,
    originalFrame: 312,
    lossVsBest: rec.gain,
  });
  expect(
    report.results.some(
      r => r.issues.some(i => i.reason === 'resourceUnavailable') && r.lossVsBest === null,
    ),
  ).toBe(true);
  const candidate = applyStateAction(scenario, rec, gameDataRepository);
  expect(scenario).toEqual(original);
  const full = await createScenarioSimulationService(gameDataRepository).simulate(
    candidate,
    base.frame,
  );
  const sum = full.receiptEntries
    .filter(
      e =>
        e.event === 'DamageApplied' &&
        e.frame >= report.decisionFrame &&
        e.targetId &&
        runtimeTargetFromEntityId(e.targetId).kind === 'enemy',
    )
    .reduce((sum, e) => sum + Number(e.data!.value), 0);
  expect(sum).toBe(rec.damage);
  await expect(
    adviseNextSkill(
      scenario,
      base,
      combo,
      0,
      gameDataRepository,
      service,
      undefined,
      AbortSignal.abort(),
    ),
  ).rejects.toThrow();
}, 30000);
