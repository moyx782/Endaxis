import type { GameDataRepository } from '../../core/game-data/gameDataRepository';
import { WorkerScenarioSimulationService } from './workerScenarioSimulationService';
import { captureScenarioSimulationGameData } from './scenarioSimulationGameData';

export function createSimulationWorker(repository: GameDataRepository) {
  return new WorkerScenarioSimulationService(
    new Worker(new URL('./scenarioSimulation.worker.ts', import.meta.url), { type: 'module' }),
    scenario => captureScenarioSimulationGameData(scenario, repository),
  );
}
