<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { GameDataRepository } from '../../../core/game-data/gameDataRepository';
import { createEmptyScenario } from '../../../core/project/createProject';
import type { ScenarioDocument, TrackIndex } from '../../../core/project/schema';
import { createDefaultOperatorInstance } from '../../../application/editor/loadoutBuildFactory';
import { setTrackOperator } from '../../timeline/interaction/timelineDocumentCommands';
import { createProjectGameDataRepository } from '../../../data/projectGameDataRepository';
import { getOperatorGameName } from '../../gameText';
import { recordingScenario, type RecordedCast } from './recordingScenario';
import { fullFrame, matchesPatch, samplePatch, type Region, type Observation } from './hud';
import { scanVideo } from './scanVideo';

const props = defineProps<{ template?: ScenarioDocument; data?: GameDataRepository }>();
const emit = defineEmits<{ import: [scenario: ScenarioDocument] }>();
const { t, locale } = useI18n();
const w = (key: string) => t('timeline.recording.' + key);
const slugs = Object.keys(import.meta.glob('../../../data/operators/*.generated.ts'))
  .map(s => s.split('/').pop()!.replace('.generated.ts', ''))
  .sort();
const roster = ref(['', '', '', '']);
const selfTeam = shallowRef<{ scenario: ScenarioDocument; data: GameDataRepository }>();
const useTemplate = computed(() => props.template?.tracks.some(track => track?.operator));
const template = computed(() => (useTemplate.value ? props.template : selfTeam.value?.scenario));
const data = computed(() => (useTemplate.value ? props.data : selfTeam.value?.data));
const issue = ref('');
watch(
  () => roster.value.slice(),
  async (team, _, cleanup) => {
    let current = true;
    cleanup(() => {
      current = false;
    });
    selfTeam.value = undefined;
    if (!team.some(Boolean)) return;
    try {
      const repo = await createProjectGameDataRepository(
        team.filter(Boolean).map(operatorSlug => ({ operatorSlug })),
      );
      let s = createEmptyScenario('recording', '');
      team.forEach((slug, i) => {
        const op = slug && repo.getOperator(slug);
        if (op)
          s = setTrackOperator(
            s,
            i as TrackIndex,
            createDefaultOperatorInstance(op),
            'recording:track:' + i,
          );
      });
      if (current) selfTeam.value = { scenario: s, data: repo };
    } catch (e) {
      if (current) issue.value = String(e);
    }
  },
);
const url = ref(''),
  name = ref(''),
  duration = ref(0),
  start = ref(0),
  end = ref(0),
  time = ref(0);
const player = ref<HTMLVideoElement | null>(null);
const progress = ref(0),
  busy = ref(false),
  searched = ref(false);
const events = shallowRef<Observation[]>([]);
let task: AbortController | undefined;
const casts = ref<RecordedCast[]>([]);
const slot = ref<TrackIndex>(0),
  action = ref('');
const slots = computed(
  () =>
    template.value?.tracks.flatMap((track, i) =>
      track?.operator
        ? [
            {
              slot: i as TrackIndex,
              name:
                data.value?.getOperator(track.operator.operatorSlug)?.displayName ??
                getOperatorGameName(track.operator.operatorSlug, locale.value),
            },
          ]
        : [],
    ) ?? [],
);
watch(
  slots,
  rows => {
    if (!rows.some(r => r.slot === slot.value)) slot.value = rows[0]?.slot ?? 0;
  },
  { immediate: true },
);
const actions = computed(() => {
  const slug = template.value?.tracks[slot.value]?.operator?.operatorSlug;
  const op = slug && data.value?.getOperator(slug);
  return op
    ? op.skillGroups
        .filter(g => ['basicAttack', 'battleSkill', 'comboSkill', 'ultimate'].includes(g.key))
        .flatMap(g =>
          g.skillIds.map((skill, i) => ({
            skill,
            group: g.key,
            label:
              t('hitEditor.skillTypes.' + g.key) + (g.skillIds.length > 1 ? ' ' + (i + 1) : ''),
          })),
        )
    : [];
});
watch(
  actions,
  rows => {
    action.value = rows.find(a => a.group === 'battleSkill')?.skill ?? rows[0]?.skill ?? '';
  },
  { immediate: true, flush: 'sync' },
);
watch(
  () => roster.value.slice(),
  (next, previous) => {
    casts.value = casts.value.filter(c => next[c.slot] === previous[c.slot]);
  },
);
const crop = ref<Region>({ ...fullFrame }),
  mode = ref<'crop' | 'icon' | null>(null);
const icon = shallowRef<{ region: Region; pixels: Uint8ClampedArray }>();
const pc = ref(true);
const origin = ref<{ x: number; y: number }>();
const outline = ref<Region>();
const validRange = computed(
  () =>
    Number.isFinite(start.value) &&
    start.value >= 0 &&
    end.value <= duration.value &&
    end.value > start.value,
);
function cancel() {
  task?.abort();
  task = undefined;
  busy.value = false;
}
function invalidate() {
  cancel();
  events.value = [];
  searched.value = false;
}
watch([start, end, crop, icon, pc], invalidate, { flush: 'sync' });
function fileChanged(e: Event) {
  const input = e.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = '';
  if (!file) return;
  invalidate();
  if (url.value) URL.revokeObjectURL(url.value);
  casts.value = [];
  crop.value = { ...fullFrame };
  icon.value = undefined;
  mode.value = null;
  outline.value = undefined;
  issue.value = '';
  name.value = file.name;
  time.value = start.value = end.value = duration.value = 0;
  url.value = URL.createObjectURL(file);
}
onScopeDispose(() => {
  cancel();
  if (url.value) URL.revokeObjectURL(url.value);
});
function loaded() {
  const d = player.value?.duration;
  if (!d || !Number.isFinite(d)) {
    issue.value = w('decode');
    return;
  }
  duration.value = end.value = d;
}
function seek(at: number) {
  if (player.value && Number.isFinite(at)) {
    player.value.pause();
    player.value.currentTime = Math.max(0, Math.min(at, duration.value));
    time.value = player.value.currentTime;
  }
}
function point(e: PointerEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
    y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
  };
}
function down(e: PointerEvent) {
  origin.value = point(e);
  outline.value = undefined;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function move(e: PointerEvent) {
  if (!origin.value) return;
  const a = origin.value,
    b = point(e);
  outline.value = {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}
function finish(e: PointerEvent) {
  move(e);
  origin.value = undefined;
  const r = outline.value;
  outline.value = undefined;
  if (!r || r.w < 0.005 || r.h < 0.005 || !player.value) return;
  if (mode.value === 'crop') crop.value = r;
  else if (mode.value === 'icon') {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    const pixels = samplePatch(ctx, player.value, r);
    if (!matchesPatch(pixels, pixels)) {
      issue.value = w('flat');
      return;
    }
    icon.value = { region: r, pixels };
  }
  mode.value = null;
  issue.value = '';
}
function pick(m: 'crop' | 'icon') {
  player.value?.pause();
  mode.value = mode.value === m ? null : m;
  outline.value = undefined;
  origin.value = undefined;
}
function box(r: Region) {
  return {
    left: r.x * 100 + '%',
    top: r.y * 100 + '%',
    width: r.w * 100 + '%',
    height: r.h * 100 + '%',
  };
}
async function scan() {
  if (!validRange.value) return;
  invalidate();
  issue.value = '';
  progress.value = 0;
  const job = new AbortController();
  task = job;
  busy.value = true;
  try {
    const found = await scanVideo(
      url.value,
      start.value,
      end.value,
      crop.value,
      pc.value,
      icon.value,
      job.signal,
      p => (progress.value = p),
    );
    if (!job.signal.aborted) {
      events.value = found;
      searched.value = true;
    }
  } catch {
    if (!job.signal.aborted) issue.value = w('decode');
  } finally {
    if (task === job) {
      busy.value = false;
      task = undefined;
    }
  }
}
function review(e: Observation) {
  seek(e.time);
  if (e.kind === 'combo' && slots.value.some(s => s.slot === e.slot)) {
    slot.value = e.slot as TrackIndex;
    action.value = actions.value.find(a => a.group === 'comboSkill')?.skill ?? '';
  }
}
function add() {
  const choice = actions.value.find(a => a.skill === action.value);
  if (!choice) return;
  const row = {
    time: player.value?.currentTime ?? time.value,
    slot: slot.value,
    group: choice.group,
    skill: choice.skill,
  };
  if (
    casts.value.some(
      c =>
        c.slot === row.slot &&
        c.skill === row.skill &&
        Math.round(c.time * 30) === Math.round(row.time * 30),
    )
  )
    return;
  casts.value = [...casts.value, row].sort((a, b) => a.time - b.time);
}
function submit() {
  if (!template.value || !data.value || !validRange.value) return;
  try {
    emit(
      'import',
      recordingScenario(
        template.value,
        'recording',
        name.value,
        start.value,
        end.value,
        casts.value,
        data.value,
      ),
    );
  } catch (e) {
    issue.value = String(e);
  }
}
</script>
<template>
  <section class="recording">
    <h2>{{ w('title') }}</h2>
    <label
      >{{ w('file') }}
      <input type="file" accept="video/*,.mkv,.mov,.mp4,.webm" @change="fileChanged"
    /></label>
    <p v-if="issue" role="alert">{{ issue }}</p>
    <template v-if="url">
      <div class="screen">
        <video
          :key="url"
          :src="url"
          ref="player"
          controls
          playsinline
          preload="auto"
          @loadedmetadata="loaded"
          @timeupdate="time = player?.currentTime ?? 0"
          @error="issue = w('decode')"
        ></video>
        <div
          v-if="mode"
          class="overlay"
          @pointerdown="down"
          @pointermove="move"
          @pointerup="finish"
          @pointercancel="
            origin = undefined;
            outline = undefined;
          "
        >
          <i v-if="outline" :style="box(outline)"></i>
        </div>
      </div>
      <template v-if="duration"
        ><p>{{ w('help') }}</p>
        <div class="controls">
          <label
            >{{ w('start') }}
            <input type="number" v-model.number="start" min="0" :max="end" step="any"
          /></label>
          <label
            >{{ w('end') }}
            <input type="number" v-model.number="end" :min="start" :max="duration" step="any"
          /></label>
          <label><input type="checkbox" v-model="pc" /> {{ w('pc') }}</label>
          <button @click="pick('crop')">{{ w('crop') }}{{ crop.w < 1 ? ' ✓' : '' }}</button>
          <button @click="pick('icon')">{{ w('icon') }}{{ icon ? ' ✓' : '' }}</button>
          <button
            v-if="icon || crop.w < 1 || crop.h < 1"
            @click="
              icon = undefined;
              crop = { ...fullFrame };
              mode = null;
            "
          >
            {{ w('reset') }}
          </button>
        </div>
        <p v-if="mode">{{ w('drag') }}</p>
        <button v-if="!busy" @click="scan" :disabled="!validRange || (!pc && !icon) || !!mode">
          {{ w('scan') }}
        </button>
        <button v-else @click="cancel">{{ w('cancel') }} {{ progress }}%</button>
        <p v-if="searched" role="status">{{ w('found') }} {{ events.length }}</p>
        <div class="events">
          <button v-for="(e, i) in events" :key="i" @click="review(e)">
            {{ e.time.toFixed(2) }}s / {{ w(e.kind === 'icon' ? 'iconEvent' : e.kind) }}
            {{ e.kind === 'combo' ? e.slot + 1 : '' }}
          </button>
        </div>
        <h3>{{ w('review') }}</h3>
        <div v-if="!useTemplate">
          <p>{{ w('defaults') }}</p>
          <label v-for="(_, i) in roster" :key="i"
            >{{ i + 1 }}
            <select :aria-label="w('operator') + ' ' + (i + 1)" v-model="roster[i]">
              <option value="">—</option>
              <option
                v-for="slug in slugs"
                :key="slug"
                :disabled="roster.includes(slug) && roster[i] !== slug"
                :value="slug"
              >
                {{ getOperatorGameName(slug, locale) }}
              </option>
            </select></label
          >
        </div>
        <p v-else>{{ w('fromProject') }} {{ template?.name }}</p>
        <div class="controls">
          <label
            >{{ w('at') }}
            <input
              type="number"
              :value="Number(time.toFixed(3))"
              step="0.033333"
              min="0"
              :max="duration"
              @change="seek(Number(($event.target as HTMLInputElement).value))"
          /></label>
          <label
            >{{ w('operator') }}
            <select :aria-label="w('operator')" v-model.number="slot">
              <option v-for="s in slots" :key="s.slot" :value="s.slot">
                {{ s.slot + 1 }} / {{ s.name }}
              </option>
            </select></label
          >
          <label
            >{{ w('skill') }}
            <select :aria-label="w('skill')" v-model="action">
              <option v-for="a in actions" :key="a.skill" :value="a.skill" :title="a.skill">
                {{ a.label }}
              </option>
            </select></label
          >
          <button :disabled="!action || time < start || time > end" @click="add">
            {{ w('add') }}
          </button>
        </div>
        <ol>
          <li v-for="(c, i) in casts" :key="i">
            <button @click="seek(c.time)">{{ c.time.toFixed(3) }}s</button>
            {{ slots.find(s => s.slot === c.slot)?.name }} /
            {{ t('hitEditor.skillTypes.' + c.group) }} <small>{{ c.skill }}</small>
            <button @click="casts.splice(i, 1)">{{ w('remove') }}</button>
          </li>
        </ol>
        <button
          class="submit"
          @click="submit"
          :disabled="
            !validRange || !casts.length || casts.some(c => c.time < start || c.time > end)
          "
        >
          {{ w('submit') }}
        </button>
      </template></template
    >
  </section>
</template>
<style scoped>
.recording {
  padding: 16px 0;
  border-bottom: 1px solid var(--ea-border);
}
h2,
h3 {
  margin: 12px 0;
  font-size: 18px;
}
.screen {
  position: relative;
  width: min(100%, 770px);
  margin: 14px 0;
}
.screen video {
  display: block;
  width: 100%;
}
.overlay {
  position: absolute;
  inset: 0;
  touch-action: none;
  cursor: crosshair;
  outline: 2px dashed var(--ea-gold);
  outline-offset: -2px;
}
.overlay i {
  position: absolute;
  border: 2px solid var(--ea-gold);
  pointer-events: none;
}
.controls,
.events {
  display: flex;
  align-items: end;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
}
.events {
  max-height: 12rem;
  overflow: auto;
}
button,
input,
select {
  font: inherit;
  color: inherit;
  max-width: 100%;
}
button,
input[type='number'],
select {
  background: var(--ea-panel-elevated);
  border: 1px solid var(--ea-border-strong);
  padding: 6px;
  min-height: 36px;
}
input[type='number'] {
  width: 8em;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.submit {
  font-weight: 650;
}
li {
  margin: 6px 0;
  overflow-wrap: anywhere;
}
small {
  color: var(--ea-fg-muted);
}
</style>
