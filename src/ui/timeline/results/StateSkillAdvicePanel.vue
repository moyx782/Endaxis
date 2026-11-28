<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type {
  PublishedScenarioSimulation,
  TimelineSkillDiagnosticReason,
} from '../useScenarioSimulation';
import { decisionStates, type DecisionState } from '../../../core/projection/decisionStates';
import { adviseNextSkill, type SkillTrial } from '../../../application/simulation/stateSkillAdvice';
import type { WorkerScenarioSimulationService } from '../../../application/simulation/workerScenarioSimulationService';
import type { GameDataRepository } from '../../../core/game-data/gameDataRepository';
import { formatSkillBlockWarnings } from '../skillBlockWarnings';
const props = defineProps<{
  published: PublishedScenarioSimulation;
  afterFrame?: number;
  repository: Pick<GameDataRepository, 'getOperator'>;
  createWorker: () => WorkerScenarioSimulationService;
  entityName: (id: string) => string;
  buffName: (id: string) => string | undefined;
  skillName: (group: string, slug: string | null) => string;
}>();
const emit = defineEmits<{ apply: [trial: SkillTrial, condition: string] }>();
const { t, te, locale } = useI18n();
const w = (key: string) => t('timeline.stateAdvice.' + key);

const states = computed(() =>
  decisionStates(
    props.published.run.receiptEntries,
    props.published.scenario,
    props.published.run.frame,
    props.afterFrame,
  ),
);
const selected = ref(''),
  occurrence = ref(0);
const state = computed(() => states.value.find(s => s.id === selected.value));
type Report = Awaited<ReturnType<typeof adviseNextSkill>>;
const report = shallowRef<Report | null>(null),
  busy = ref(false),
  completed = ref(0),
  total = ref(0),
  error = ref('');
const cache = new Map<string, Report>();
let worker: WorkerScenarioSimulationService | undefined;
let controller: AbortController | undefined;
function stop() {
  controller?.abort();
  controller = undefined;
  worker?.dispose();
  worker = undefined;
  busy.value = false;
}
function reset() {
  stop();
  report.value = null;
  error.value = '';
}
watch(
  () => props.published,
  () => {
    reset();
    cache.clear();
    selected.value = states.value[0]?.id ?? '';
    occurrence.value = 0;
  },
  { flush: 'sync', immediate: true },
);
watch(
  selected,
  () => {
    reset();
    occurrence.value = 0;
  },
  { flush: 'sync' },
);
watch(occurrence, reset, { flush: 'sync' });
onScopeDispose(stop);
function stateLabel(s: DecisionState) {
  const name = props.entityName(s.owner);
  if (s.kind === 'combo') return name + ' · ' + w('combo');
  if (s.kind === 'broken') return name + ' · ' + w('broken');
  return name + ' · ' + (props.buffName(s.key) ?? s.key) + ' ×' + s.layers;
}
function skill(r: SkillTrial) {
  const track = props.published.scenario.tracks.find(track => track?.id === r.trackId);
  return (
    props.entityName(r.trackId) +
    ' / ' +
    t('hitEditor.skillTypes.' + r.group) +
    ' / ' +
    props.skillName(r.group, track?.operator?.operatorSlug ?? null)
  );
}
function issueText(r: SkillTrial) {
  return [
    ...new Set(
      r.issues.map(i => {
        if (te('timeline.stateAdvice.' + i.reason)) return w(i.reason);
        return formatSkillBlockWarnings({
          reasons: [i.reason as TimelineSkillDiagnosticReason],
          castLabel: () => undefined,
          t,
        });
      }),
    ),
  ].join(' ');
}
const fmt = (n: number | null) =>
  n === null ? '—' : n.toLocaleString(locale.value, { maximumFractionDigits: 2 });
async function compare() {
  const condition = state.value;
  if (!condition) return;
  reset();
  const key = JSON.stringify([condition.id, occurrence.value]);
  const saved = cache.get(key);
  if (saved) {
    report.value = saved;
    return;
  }
  const job = new AbortController();
  controller = job;
  busy.value = true;
  try {
    worker = props.createWorker();
    const r = await adviseNextSkill(
      props.published.scenario,
      props.published.run,
      condition,
      occurrence.value,
      props.repository,
      worker,
      (done, count) => {
        completed.value = done;
        total.value = count;
      },
      job.signal,
    );
    if (!job.signal.aborted) {
      cache.set(key, r);
      report.value = r;
    }
  } catch (e) {
    if (!job.signal.aborted) error.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (controller === job) stop();
  }
}
</script>
<template>
  <section class="state-advice">
    <h2>{{ w('title') }}</h2>
    <p>{{ w('how') }}</p>
    <p v-if="!states.length">{{ w('empty') }}</p>
    <div v-else class="controls">
      <label
        >{{ w('when') }}
        <select v-model="selected">
          <option v-for="s in states" :key="s.id" :value="s.id">{{ stateLabel(s) }}</option>
        </select></label
      >
      <label v-if="state"
        >{{ w('occurrence') }}
        <select v-model.number="occurrence">
          <option v-for="(i, n) in state.intervals" :key="i.start" :value="n">
            {{ n + 1 }} · [{{ i.start }}, {{ i.endExclusive }})f
          </option>
        </select></label
      >
      <button v-if="!busy" type="button" @click="compare">{{ w('compare') }}</button>
      <button v-else type="button" @click="stop">
        {{ w('cancel') }} ({{ completed }}/{{ total }})
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="report">
      <p class="recommendation">
        <strong
          >{{ w('recommend') }} ·
          {{ report.recommendation ? skill(report.recommendation) : w('wait') }}</strong
        >
        <template v-if="report.recommendation">
          · {{ report.recommendation.frame }}f · +{{ fmt(report.recommendation.gain) }}</template
        >
      </p>
      <p>
        {{ w('baseline') }} {{ fmt(report.baselineDamage) }} · {{ report.decisionFrame }}–{{
          report.endFrame
        }}f
        <span v-if="report.baselineWarnings">
          · {{ w('warnings') }} {{ report.baselineWarnings }}</span
        >
      </p>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>{{ w('action') }}</th>
              <th>{{ w('input') }}</th>
              <th>{{ w('damage') }}</th>
              <th>{{ w('delta') }}</th>
              <th>{{ w('loss') }}</th>
              <th>{{ w('check') }}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in report.results" :key="JSON.stringify([r.trackId, r.skill])">
              <td :title="r.skill">
                {{ skill(r) }}
                <small>{{
                  r.originalFrame === undefined
                    ? w('extra')
                    : w('planned') + ' ' + r.originalFrame + 'f'
                }}</small>
              </td>
              <td>{{ r.damage === null ? '—' : r.frame + 'f' }}</td>
              <td>{{ fmt(r.damage) }}</td>
              <td>{{ r.gain !== null && r.gain > 0 ? '+' : '' }}{{ fmt(r.gain) }}</td>
              <td>
                {{ fmt(r.lossVsBest) }}
                <small v-if="r.lossPercent !== null">{{ fmt(r.lossPercent) }}%</small>
              </td>
              <td>{{ r.issues.length ? issueText(r) : w('ok') }}</td>
              <td>
                <button
                  v-if="!r.issues.length && state"
                  type="button"
                  @click="emit('apply', r, stateLabel(state))"
                >
                  {{ w('apply') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
<style scoped>
h2 {
  font-size: 20px;
}
.state-advice {
  padding: 4px 0 16px;
  margin: 0 0 14px;
  color: var(--ea-dialog-body);
}
button,
select {
  padding: 6px 10px;
  border: 1px solid var(--ea-border);
  color: inherit;
  background: var(--ea-dialog-bg);
  max-width: 100%;
}
button {
  cursor: pointer;
}
button:hover {
  background: var(--ea-surface-row);
}
.controls button {
  background: var(--ea-gold);
  color: #191919;
  font-weight: 650;
}
.controls select,
.controls button {
  min-height: 44px;
}
.controls {
  display: flex;
  gap: 10px;
  align-items: end;
  flex-wrap: wrap;
}
label {
  display: grid;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}
.recommendation {
  border-inline-start: 4px solid var(--ea-fg);
  padding: 12px;
  background: var(--ea-surface-row);
}
.scroll {
  overflow: auto;
  max-width: 100%;
}
table {
  width: 100%;
  min-width: 770px;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}
th,
td {
  text-align: left;
  padding: 6px;
  border-top: 1px solid var(--ea-border);
}
td:first-child {
  min-width: 155px;
}
td:nth-child(6) {
  width: 36%;
  overflow-wrap: anywhere;
}
td button {
  white-space: nowrap;
  min-height: 40px;
}
th {
  white-space: nowrap;
}
small {
  display: block;
  color: var(--ea-fg-muted);
}
</style>
