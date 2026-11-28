<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { PROJECT_FPS } from '../../../core/project/schema';
import type { PublishedScenarioSimulation } from '../useScenarioSimulation';
import type { CombatObjectOrigins } from '../../../core/projection/combatObjectOrigins';
import type { BuffTimelineSegment } from '../../../core/projection/buffTimelineViz';
import { combatObjectKey } from '../../../core/combat/receipt/combatObjectIdentity';
import type { AppliedDamageModifier } from '../../../core/combat/state/foundationState';
import {
  indexOutputWindow,
  findOutputWindow,
  type DamageMeasure,
} from '../../../core/projection/outputWindow';

const props = defineProps<{
  published: PublishedScenarioSimulation;
  origins: CombatObjectOrigins;
  entityName: (id: string) => string;
  elementName: (id: string) => string;
  skillName: (key: string) => string;
  stateName: (state: BuffTimelineSegment) => string | undefined;
}>();
const { t, locale } = useI18n();
const seconds = ref<number | string>(5);
const measure = ref<DamageMeasure>('value');
const frames = computed(() => Math.round(Number(seconds.value) * PROJECT_FPS));
const index = computed(() =>
  indexOutputWindow(
    props.published.run.receiptHistory.toArray(),
    props.published.scenario,
    props.published.run.frame,
    props.origins,
  ),
);
const result = computed(() => findOutputWindow(index.value, frames.value, measure.value));
const formatter = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 3 }));
const format = (value: number) => formatter.value.format(value);
const w = (key: string) => t('timeline.outputWindow.' + key);
const page = ref(0);
const pageSize = 20;
watch(
  result,
  () => {
    page.value = 0;
  },
  { flush: 'sync' },
);
const rows = computed(
  () => result.value?.hits.slice(page.value * pageSize, (page.value + 1) * pageSize) ?? [],
);
const totals = computed(() => {
  const r = result.value;
  if (!r) return [];
  function group(
    title: string,
    values: ReadonlyMap<string | undefined, number>,
    label: (id: string) => string,
  ) {
    return {
      title,
      rows: [...values]
        .sort((a, b) => b[1] - a[1])
        .map(([key, value]) => ({ key, label: key ? label(key) : w('unknown'), value })),
    };
  }
  return [
    group('operator', r.byOperator, props.entityName),
    group('skill', r.bySkill, props.skillName),
    group('type', r.byType, props.elementName),
  ];
});
function modifierText(m: AppliedDamageModifier) {
  const effect =
    m.kind === 'attribute'
      ? m.attribute + ' / ' + m.slot + ' ' + format(m.value)
      : m.kind === 'multiplyValue'
        ? '×' + format(m.multiplier)
        : m.zone + ' ' + format(m.addition);
  const ref = m.buff && { kind: 'buff' as const, ...m.buff };
  const buffId = m.buffId ?? (ref && props.origins.get(ref).fact?.data?.buffId);
  return [
    props.entityName(m.sourceId),
    buffId,
    ref && '#' + ref.instanceId,
    m.sourceActionId,
    effect,
  ]
    .filter(Boolean)
    .join(' · ');
}
</script>
<template>
  <section class="output-window">
    <header>
      <h3>{{ w('title') }}</h3>
      <div class="controls">
        <label
          >{{ w('width') }} <input v-model="seconds" type="number" min="0.033333" step="any"
        /></label>
        <select v-model="measure" :aria-label="w('metric')">
          <option value="value">{{ w('value') }}</option>
          <option value="actualDamage">{{ w('actualDamage') }}</option>
        </select>
      </div>
    </header>
    <p v-if="!result" role="status">
      {{ w('invalid') }} (1–{{ index.endExclusive - index.firstFrame }}f)
    </p>
    <template v-else>
      <dl class="metrics">
        <div>
          <dt>{{ w('interval') }}</dt>
          <dd>
            [{{ format(result.startFrame / PROJECT_FPS) }},
            {{ format(result.endExclusive / PROJECT_FPS) }}) s
          </dd>
          <small>[{{ result.startFrame }}, {{ result.endExclusive }})f · {{ frames }}f</small>
        </div>
        <div>
          <dt>{{ w('settled') }}</dt>
          <dd :title="String(result.total)">{{ format(result.total) }}</dd>
        </div>
        <div>
          <dt>{{ w('dps') }}</dt>
          <dd>{{ format(result.dps) }}</dd>
        </div>
        <div>
          <dt>{{ w('castDamage') }}</dt>
          <dd :title="String(result.castDamage)">{{ format(result.castDamage) }}</dd>
          <small>{{ w('through') }} {{ published.run.frame }}f</small>
        </div>
      </dl>
      <p v-if="!result.hits.length">{{ w('empty') }}</p>
      <template v-else>
        <details>
          <summary>{{ w('breakdown') }}</summary>
          <div class="breakdown">
            <section v-for="group in totals" :key="group.title">
              <h4>{{ w(group.title) }}</h4>
              <div v-for="row in group.rows" :key="row.key ?? ''" class="pair">
                <span :title="row.key">{{ row.label }}</span
                ><b>{{ format(row.value) }}</b>
              </div>
            </section>
          </div>
        </details>
        <details>
          <summary>{{ w('coverage') }} · {{ result.coverage.length }}</summary>
          <p>{{ w('coverageNote') }}</p>
          <div
            v-for="{ state, hits } in result.coverage"
            :key="JSON.stringify([state.targetId, state.buffId])"
            class="pair"
          >
            <span :title="state.buffId"
              >{{ entityName(state.targetId) }} · {{ stateName(state) ?? state.buffId }}</span
            ><b
              >{{ hits }}/{{ result.hits.length }} ·
              {{ format((100 * hits) / result.hits.length) }}%</b
            >
          </div>
        </details>
        <details open>
          <summary>{{ w('hits') }} · {{ result.hits.length }}</summary>
          <div class="hit-list">
            <details v-for="hit in rows" :key="hit.entry.sequence" class="hit">
              <summary>
                <span>{{ hit.entry.frame }}f · #{{ hit.entry.sequence }}</span>
                <span
                  >{{ hit.operatorId ? entityName(hit.operatorId) : w('unknown') }} ·
                  {{ hit.skillKey ? skillName(hit.skillKey) : w('unknown') }}</span
                >
                <span>{{ entityName(hit.targetId) }} · {{ elementName(hit.damageType) }}</span
                ><b :title="String(hit[measure])">{{ format(hit[measure]) }}</b>
              </summary>
              <p>
                {{ w('source') }} · {{ hit.entry.sourceId }} → {{ hit.targetId }} ·
                {{ hit.entry.data?.buffId ?? hit.entry.data?.stepKey ?? hit.entry.event }}
                <template v-if="hit.castId"> · {{ hit.castId }} ({{ hit.castFrame }}f)</template>
              </p>
              <p v-if="hit.entry.producedBy">
                {{ w('producer') }} · {{ combatObjectKey(hit.entry.producedBy) }}
              </p>
              <p v-if="hit.entry.data?.usesAttackSnapshot">
                {{ w('snapshot') }} · {{ hit.entry.data.attack }} /
                {{ hit.entry.data.currentAttack }}
              </p>
              <h4>{{ w('modifiers') }}</h4>
              <ul v-if="hit.entry.appliedDamageModifiers?.length">
                <li v-for="(m, i) in hit.entry.appliedDamageModifiers" :key="i">
                  {{ modifierText(m) }}
                </li>
              </ul>
              <p v-else>{{ w('noneRecorded') }}</p>
              <h4>{{ w('states') }}</h4>
              <ul v-if="hit.states.length">
                <li v-for="s in hit.states" :key="s.startSequence" :title="s.buffId">
                  {{ entityName(s.targetId) }} · {{ stateName(s) ?? s.buffId }} #{{
                    s.instanceId
                  }}
                  ×{{ s.layers }}
                  <template v-if="s.sourceId">
                    ← {{ entityName(s.sourceId) }} {{ s.sourceActionId }}</template
                  >
                </li>
              </ul>
              <p v-else>{{ w('noneRecorded') }}</p>
            </details>
          </div>
          <nav v-if="result.hits.length > pageSize">
            <button :disabled="page === 0" @click="page--">{{ w('prev') }}</button> {{ page + 1 }} /
            {{ Math.ceil(result.hits.length / pageSize) }}
            <button :disabled="(page + 1) * pageSize >= result.hits.length" @click="page++">
              {{ w('next') }}
            </button>
          </nav>
        </details>
      </template>
    </template>
  </section>
</template>
<style scoped>
.output-window {
  margin-bottom: 24px;
  padding: 16px;
  border: 1px solid var(--ea-border);
  border-radius: var(--ea-control-radius);
  color: var(--ea-dialog-body);
  font-variant-numeric: tabular-nums;
}
header,
.controls,
.pair,
nav {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
header,
.pair {
  justify-content: space-between;
}
h3,
h4,
p {
  margin: 8px 0;
}
h3 {
  font-size: 16px;
}
h4,
summary {
  font-size: 13px;
}
input,
select,
button {
  background: var(--ea-dialog-bg);
  border: 1px solid var(--ea-border);
  border-radius: var(--ea-control-radius);
  padding: 5px 8px;
  color: inherit;
}
input {
  width: 65px;
}
.metrics,
.breakdown {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
}
.metrics {
  background: var(--ea-fill-muted);
  padding: 14px;
}
.metrics dt,
small,
.hit p {
  color: var(--ea-fg-muted);
}
.metrics dd {
  margin: 5px 0;
  color: var(--ea-gold);
  font-weight: 650;
  font-size: 18px;
}
details {
  border-top: 1px solid var(--ea-border);
  padding: 8px 0;
}
summary {
  cursor: pointer;
}
.pair,
.hit,
li {
  overflow-wrap: anywhere;
}
.hit summary {
  display: grid;
  grid-template-columns: 6em 1.4fr 1fr auto;
  gap: 10px;
}
.hit summary::before {
  content: none;
}
.hit-list {
  max-height: 340px;
  overflow: auto;
}
.hit {
  padding: 8px;
}
.hit[open] {
  background: var(--ea-fill-muted);
}
.hit h4 {
  font-weight: 600;
}
.hit ul {
  margin: 4px 0;
  padding-left: 22px;
}
.pair {
  align-items: baseline;
  padding: 4px 0;
  gap: 4px;
}
nav {
  justify-content: flex-end;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
}
@media (max-width: 600px) {
  .hit summary {
    grid-template-columns: 1fr 1fr;
  }
  .metrics {
    grid-template-columns: 1fr 1fr;
  }
}
</style>
