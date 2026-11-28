import type { GameDataRepository } from '../../../core/game-data/gameDataRepository';
import { createEmptyScenario } from '../../../core/project/createProject';
import { PROJECT_FPS, type ScenarioDocument, type TrackIndex } from '../../../core/project/schema';
import { mapLevelEnemies } from '../../../core/project/level';
import { placeSkillGroup } from '../../timeline/interaction/placeSkillGroup';

export interface RecordedCast {
  time: number;
  slot: TrackIndex;
  group: string;
  skill: string;
}
export function recordingScenario(
  template: ScenarioDocument,
  id: string,
  name: string,
  origin: number,
  end: number,
  casts: readonly RecordedCast[],
  data: GameDataRepository,
) {
  if (
    !Number.isFinite(origin) ||
    !Number.isFinite(end) ||
    origin < 0 ||
    end <= origin ||
    !casts.length
  )
    throw new Error('Invalid recording interval');
  let scenario = createEmptyScenario(id, name);
  scenario.tracks = template.tracks.map(track =>
    track ? { ...track, skillCasts: [] } : null,
  ) as ScenarioDocument['tracks'];
  scenario.level = mapLevelEnemies(template.level, instance => {
    const enemy = { ...instance.enemy };
    delete enemy.lifecycle;
    return { ...instance, enemy };
  });
  scenario.globalConfig = template.globalConfig;
  scenario.mechanics = template.mechanics;
  scenario.battle = {
    ...template.battle,
    durationFrames: Math.max(1, Math.ceil((end - origin) * PROJECT_FPS)),
  };
  delete scenario.battle.simulationRange;
  delete scenario.battle.hitCriticalOverrides;
  delete scenario.battle.hitWeaknessBreaks;
  let sequence = 0;
  for (const cast of [...casts].sort((a, b) => a.time - b.time)) {
    const slug = template.tracks[cast.slot]?.operator?.operatorSlug;
    const operator = slug && data.getOperator(slug);
    if (!operator || !Number.isFinite(cast.time) || cast.time < origin || cast.time > end)
      throw new Error('Invalid recorded action');
    scenario = placeSkillGroup({
      scenario,
      trackIndex: cast.slot,
      operator,
      skillGroupKey: cast.group,
      skillKey: cast.skill,
      startFrame: Math.round((cast.time - origin) * PROJECT_FPS),
      ids: { allocate: () => 'recording:cast:' + ++sequence },
    }).scenario;
  }
  return scenario;
}
