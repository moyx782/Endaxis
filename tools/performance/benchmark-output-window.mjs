// Real combat first, then independently time indexing and a cached 150-frame query.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  logLevel: 'silent',
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
const load = name => vite.ssrLoadModule('/src/' + name + '.ts');
try {
  const { indexOutputWindow, findOutputWindow } = await load('core/projection/outputWindow');
  const { createEditorSimulationService } = await load(
    'application/simulation/editorSimulationService',
  );
  const { createProjectGameDataRepository } = await load('data/projectGameDataRepository');
  const { createProjectGameDataIndex, getProjectDefinitionLibrary } = await load(
    'core/project/projectDefinitionLibrary',
  );
  let project, scenario;
  if (process.argv[2]) {
    const { parseProjectDocument } = await load('core/project/serialization');
    const parsed = parseProjectDocument(await readFile(process.argv[2], 'utf8'));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed));
    project = parsed.value;
    scenario = project.scenarios.find(s => s.id === project.activeScenarioId);
  } else {
    const { createLowStarShareRegressionScenario } = await load(
      'application/simulation/testSupport/publicShareRegressionFixture',
    );
    ({ scenario } = createLowStarShareRegressionScenario());
    project = { scenarios: [scenario] };
  }
  const repo = createProjectGameDataIndex(
    await createProjectGameDataRepository(project),
    getProjectDefinitionLibrary(project),
  );
  const end = scenario.battle.simulationRange?.endFrame ?? scenario.battle.durationFrames;
  const run = () => createEditorSimulationService(repo).simulate(scenario, end);
  const first = performance.now(),
    simulation = await run(),
    simulationMs = performance.now() - first;
  function index(history) {
    return indexOutputWindow(history, scenario, end);
  }
  const entries = simulation.receiptHistory.toArray();
  const makeIndex = () => index(entries);
  const indexed = makeIndex();
  const width = 150;
  const query = () => findOutputWindow(indexed, width);
  const best = query();
  if (!best) throw new Error('Scenario needs a complete five-second window.');
  // Independently filter raw receipts for every valid start. This verifies both the amount and the tie-break.
  const { runtimeTargetFromEntityId } = await load('core/game-data/logicalAbilityEntity');
  const hits = entries.filter(
    e =>
      e.event === 'DamageApplied' &&
      e.targetId &&
      runtimeTargetFromEntityId(e.targetId).kind === 'enemy',
  );
  let max = -1,
    bestStart;
  for (let start = indexed.firstFrame; start <= end + 1 - width; start++) {
    const total = hits
      .filter(h => h.frame >= start && h.frame < start + width)
      .reduce((s, h) => s + h.data.value, 0);
    if (total > max) {
      max = total;
      bestStart = start;
    }
  }
  assert.equal(best.startFrame, bestStart);
  assert.equal(best.total, max);
  const second = findOutputWindow(index((await run()).receiptHistory.toArray()), width);
  assert.deepEqual(second, best);
  const median = fn => {
    fn();
    const times = [];
    for (let i = 0; i < 21; i++) {
      const start = performance.now();
      fn();
      times.push(performance.now() - start);
    }
    return +times.sort((a, b) => a - b)[10].toFixed(3);
  };
  console.log(
    JSON.stringify(
      {
        scenario: scenario.name,
        receipts: entries.length,
        enemyHits: hits.length,
        firstSimulationMs: +simulationMs.toFixed(2),
        indexMedianMs: median(makeIndex),
        queryMedianMs: median(query),
        startFrame: best.startFrame,
        endExclusive: best.endExclusive,
        total: best.total,
        dps: best.dps,
        castDamage: best.castDamage,
        windowHits: best.hits.length,
      },
      null,
      2,
    ),
  );
} finally {
  await vite.close();
}
