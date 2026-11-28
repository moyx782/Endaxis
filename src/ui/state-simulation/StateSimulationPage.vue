<script setup lang="ts">
import {
  defineAsyncComponent,
  computed,
  onMounted,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';
import { openProject } from '../../application/openProject';
import { applyStateAction, type SkillTrial } from '../../application/simulation/stateSkillAdvice';
import { createSimulationWorker } from '../../application/simulation/createSimulationWorker';
import type { GameDataRepository } from '../../core/game-data/gameDataRepository';
import type { EndaxisProjectDocument, ScenarioDocument } from '../../core/project/schema';
import { serializeProjectDocument } from '../../core/project/serialization';
import {
  createProjectGameDataIndex,
  getProjectDefinitionLibrary,
} from '../../core/project/projectDefinitionLibrary';
import { levelEnemies } from '../../core/project/level';
import { loadBrowserProject } from '../../data/browserProjectStorage';
import { createProjectGameDataRepository } from '../../data/projectGameDataRepository';
import { getOperatorGameName, getEnemyGameName, getOperatorCombatSkillName } from '../gameText';
import { projectOpenFailureMessage } from '../timeline/projectOpenFailureMessage';
import { downloadProjectJson } from '../timeline/projectFileSession';
import {
  collectBuffDisplayNameKeys,
  resolveBuffDisplayName,
} from '../timeline/results/buffDisplayName';
import type { PublishedScenarioSimulation } from '../timeline/useScenarioSimulation';
import StateSkillAdvicePanel from '../timeline/results/StateSkillAdvicePanel.vue';
import { STATE_PROJECT_KEY } from './session';

import { createEmptyProject } from '../../core/project/createProject';
import { allocateScenarioId, MAX_PROJECT_SCENARIOS } from '../timeline/scenarioProjectCommands';
import {
  formatSkillBlockWarnings,
  indexSkillResourceWarnings,
} from '../timeline/skillBlockWarnings';
import { projectSkillCastActualStartFrames } from '../../core/projection/timelineDisplayTime';
const RecordingImport = defineAsyncComponent(() => import('./recording/RecordingImport.vue'));
const showRecording = ref(false);
const emit = defineEmits<{ initialReady: [] }>();
const { t, te, locale } = useI18n();
const w = (key: string) => t('timeline.stateAdvice.' + key);
const source = shallowRef<{ project: EndaxisProjectDocument; data: GameDataRepository }>();
const selected = ref('');
interface Step {
  scenario: ScenarioDocument;
  trial: SkillTrial;
  condition: string;
}
const branches = shallowRef<Record<string, Step[]>>({});
const history = computed(() =>
  Object.hasOwn(branches.value, selected.value) ? branches.value[selected.value]! : [],
);
const scenario = computed(
  () =>
    history.value.at(-1)?.scenario ??
    source.value?.project.scenarios.find(s => s.id === selected.value),
);
const published = shallowRef<PublishedScenarioSimulation | null>(null);
const loading = ref(false),
  loadError = ref(''),
  simulationError = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
let revision = 0;
async function readProject(read: () => Promise<string | undefined>, remember = false) {
  const request = ++revision;
  loading.value = true;
  loadError.value = '';
  try {
    const raw = await read();
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    const base = await createProjectGameDataRepository(parsed);
    const result = openProject(parsed, { gameDataRepository: base });
    if (!result.ok) throw new Error(projectOpenFailureMessage(result));
    if (request !== revision) return;
    const project = result.project;
    const data = createProjectGameDataIndex(base, getProjectDefinitionLibrary(project));
    source.value = { project, data };
    selected.value = project.activeScenarioId;
    branches.value = {};
    if (remember) sessionStorage.setItem(STATE_PROJECT_KEY, raw);
  } catch (e) {
    if (request === revision) loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (request === revision) loading.value = false;
  }
}
function openExample() {
  void readProject(async () => (await import('./examples/four-operator.json?raw')).default);
}
function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void readProject(() => file.text(), true);
}
onMounted(() => {
  document.title = w('page') + ' | Endaxis';
  emit('initialReady');
  void readProject(
    async () => sessionStorage.getItem(STATE_PROJECT_KEY) ?? (await loadBrowserProject()),
  );
});
onScopeDispose(() => {
  revision++;
});
watch([scenario, source], async ([current, context], _, cleanup) => {
  published.value = null;
  simulationError.value = '';
  if (!current || !context) return;
  const controller = new AbortController();
  const worker = createSimulationWorker(context.data);
  cleanup(() => {
    controller.abort();
    worker.dispose();
  });
  try {
    const run = await worker.simulate(
      current,
      current.battle.simulationRange?.endFrame ?? current.battle.durationFrames,
      controller.signal,
    );
    if (!controller.signal.aborted) published.value = { scenario: current, run };
  } catch (e) {
    if (!controller.signal.aborted)
      simulationError.value = e instanceof Error ? e.message : String(e);
  } finally {
    worker.dispose();
  }
});
function trialWorker() {
  return createSimulationWorker(source.value!.data);
}
function entityName(id: string) {
  const current = scenario.value;
  const slug = current?.tracks.find(track => track?.id === id)?.operator?.operatorSlug;
  if (slug) {
    const op = source.value?.data.getOperator(slug);
    return op?.displayName ?? getOperatorGameName(op?.assetSlug ?? slug, locale.value);
  }
  const enemy = current && levelEnemies(current.level).find(item => item.id === id);
  if (!enemy) return id;
  return (
    enemy.name ||
    (enemy.enemy.source.kind === 'custom'
      ? t('resourceMonitor.enemy.custom')
      : getEnemyGameName(enemy.enemy.source.enemyId.replaceAll('_', '-'), locale.value))
  );
}
const buffKeys = computed(() =>
  collectBuffDisplayNameKeys([
    source.value?.data.getCommonBuffDefinitions?.() ?? {},
    ...(scenario.value?.tracks.flatMap(track => {
      const op = track?.operator && source.value?.data.getOperator(track.operator.operatorSlug);
      return op?.buffDefinitions ? [op.buffDefinitions] : [];
    }) ?? []),
  ]),
);
function buffName(id: string) {
  return resolveBuffDisplayName(id, { t, te }, undefined, undefined, buffKeys.value);
}
function skillName(group: string, slug: string | null) {
  const asset = slug && source.value?.data.getOperator(slug)?.assetSlug;
  return slug ? getOperatorCombatSkillName(asset ?? slug, group, locale.value) : group;
}
function apply(trial: SkillTrial, condition: string) {
  if (!source.value || !published.value || trial.issues.length) return;
  const next = applyStateAction(published.value.scenario, trial, source.value.data);
  branches.value = {
    ...branches.value,
    [selected.value]: [...history.value, { scenario: next, trial, condition }],
  };
}
function undo() {
  branches.value = { ...branches.value, [selected.value]: history.value.slice(0, -1) };
}
const importedRecording = computed(() =>
  scenario.value?.tracks.some(track =>
    track?.skillCasts.some(c => c.id.startsWith('recording:cast:')),
  ),
);
const recordingStats = computed(() => {
  if (!published.value || !importedRecording.value) return;
  const { scenario, run } = published.value;
  const casts = scenario.tracks.flatMap(track => track?.skillCasts ?? []);
  const starts = projectSkillCastActualStartFrames(run.receiptEntries);
  const resourceWarnings = indexSkillResourceWarnings(run.receiptEntries);
  const diagnostics = [
    ...run.availabilityDiagnostics,
    ...run.executionDiagnostics,
    ...run.comboWindowDiagnostics,
  ];
  const details = diagnostics.map(d => {
    const castId = d.receiptSequences
      .map(seq => run.receiptHistory.get(seq)?.data?.castId)
      .find((v): v is string => typeof v === 'string');
    return {
      frame: d.frame,
      owner: entityName(d.sourceId),
      text: formatSkillBlockWarnings({
        reasons: d.reasons,
        resourceWarnings: castId ? resourceWarnings.get(castId) : undefined,
        castLabel: () => undefined,
        t,
      }),
    };
  });
  return {
    details,
    total: casts.length,
    started: casts.filter(c => starts.has(c.id)).length,
    warnings: diagnostics.length,
  };
});
async function importRecording(draft: ScenarioDocument) {
  if (loading.value) return;
  const previous = source.value?.project;
  if (previous && previous.scenarios.length >= MAX_PROJECT_SCENARIOS) {
    loadError.value = t('timeline.recording.limit');
    return;
  }
  const project = previous ?? createEmptyProject({ createdWith: 'Endaxis' });
  const id = previous ? allocateScenarioId(project) : project.activeScenarioId;
  const recorded = { ...draft, id };
  const next = {
    ...project,
    activeScenarioId: id,
    scenarios: [...(previous?.scenarios ?? []), recorded],
  };
  const request = ++revision;
  loading.value = true;
  loadError.value = '';
  try {
    const base = await createProjectGameDataRepository(next);
    const result = openProject(next, { gameDataRepository: base });
    if (!result.ok) throw new Error(projectOpenFailureMessage(result));
    if (request !== revision) return;
    source.value = {
      project: result.project,
      data: createProjectGameDataIndex(base, getProjectDefinitionLibrary(result.project)),
    };
    selected.value = id;
    showRecording.value = false;
  } catch (e) {
    if (request === revision) loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (request === revision) loading.value = false;
  }
}
function exportDraft() {
  if (!source.value || !scenario.value) return;
  const project = source.value.project;
  const draft = {
    ...project,
    activeScenarioId: selected.value,
    scenarios: project.scenarios.map(
      s =>
        (Object.hasOwn(branches.value, s.id)
          ? branches.value[s.id]?.at(-1)?.scenario
          : undefined) ?? s,
    ),
  };
  downloadProjectJson(
    serializeProjectDocument(draft, true),
    scenario.value.name + '-' + w('page') + '.json',
  );
}
</script>
<template>
  <main class="state-page">
    <div class="workbench">
      <header>
        <h1>{{ w('page') }}</h1>
        <div class="import-actions">
          <button
            type="button"
            :aria-expanded="showRecording"
            @click="showRecording = !showRecording"
          >
            {{ t('timeline.recording.title') }}
          </button>
          <button type="button" @click="fileInput?.click()">{{ w('import') }}</button
          ><input
            hidden
            ref="fileInput"
            type="file"
            accept=".json,application/json"
            @change="importFile"
          />
        </div>
      </header>
      <RecordingImport
        v-if="showRecording"
        :key="selected"
        :template="scenario"
        :data="source?.data"
        @import="importRecording"
      />
      <p role="alert" v-if="loadError">{{ loadError }}</p>
      <p role="status" v-if="loading">{{ w('loading') }}</p>
      <p v-else-if="!source">{{ w('noProject') }}</p>
      <button
        v-if="!loading && !scenario?.tracks.some(track => track?.operator)"
        type="button"
        @click="openExample"
      >
        {{ w('example') }}
      </button>
      <template v-if="source && scenario">
        <div class="project">
          <label
            >{{ w('scenario') }}
            <select v-model="selected">
              <option v-for="s in source.project.scenarios" :key="s.id" :value="s.id">
                {{ s.name }}
              </option>
            </select></label
          >
          <span>{{
            scenario.tracks
              .flatMap(track => (track?.operator ? [entityName(track.id)] : []))
              .join(' / ')
          }}</span>
        </div>
        <div v-if="recordingStats" class="project">
          <span role="status">{{ t('timeline.recording.stats', recordingStats) }}</span
          ><button v-if="!history.length" type="button" @click="exportDraft">
            {{ w('export') }}
          </button>
        </div>
        <details v-if="recordingStats?.warnings">
          <summary>{{ w('check') }}</summary>
          <ul>
            <li v-for="(d, i) in recordingStats.details" :key="i">
              {{ d.frame }}f / {{ d.owner }} / {{ d.text }}
            </li>
          </ul>
        </details>
        <section class="steps" v-if="history.length">
          <h2>{{ w('steps') }}</h2>
          <ol>
            <li v-for="(step, i) in history" :key="i">
              {{ step.condition }} → {{ entityName(step.trial.trackId) }} /
              {{ t('hitEditor.skillTypes.' + step.trial.group) }}
              <small>{{ step.trial.frame }}f</small>
            </li>
          </ol>
          <button type="button" @click="undo">{{ w('undo') }}</button>
          <button type="button" @click="exportDraft">{{ w('export') }}</button>
        </section>
        <p role="alert" v-if="simulationError">{{ simulationError }}</p>
        <StateSkillAdvicePanel
          v-else-if="published"
          :published="published"
          :repository="source.data"
          :create-worker="trialWorker"
          :after-frame="history.at(-1)?.trial.frame"
          :entity-name="entityName"
          :skill-name="skillName"
          :buff-name="buffName"
          @apply="apply"
        />
        <p role="status" v-else>{{ w('simulating') }}</p>
      </template>
    </div>
  </main>
</template>
<style scoped>
.state-page {
  height: 100%;
  overflow: auto;
  background: var(--ea-bg);
  color: var(--ea-fg);
  padding: clamp(16px, 4vw, 56px);
}
.workbench {
  max-width: 1180px;
  margin: 0 auto;
}
header,
.project {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--ea-border);
  padding: 14px 0;
}
header {
  border-top: 4px solid var(--ea-fg);
}
h1 {
  font-size: clamp(24px, 4vw, 38px);
  margin: 0;
}
h2 {
  font-size: 18px;
}
button,
select {
  font: inherit;
  min-height: 44px;
  padding: 6px 12px;
  color: var(--ea-fg);
  background: var(--ea-panel-elevated);
  border: 1px solid var(--ea-border-strong);
  max-width: 100%;
}
button {
  cursor: pointer;
}
.project span,
small {
  color: var(--ea-fg-muted);
}
.project label {
  min-width: 0;
  max-width: 100%;
}
.steps {
  border-bottom: 1px solid var(--ea-border);
  padding: 0 0 14px;
}
.steps li {
  margin-bottom: 6px;
}
[role='alert'] {
  border-left: 4px solid var(--ea-fg);
  padding: 12px;
  background: var(--ea-surface-row);
}
</style>
