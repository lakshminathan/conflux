import type { Engine, EngineDeps } from '../contracts.ts';
import { createRunner, previewPipeline } from './runner.ts';
import { createScheduler } from './schedule.ts';
import { validatePipeline } from './validate.ts';

export function createEngine(deps: EngineDeps): Engine {
  const runner = createRunner(deps);
  const scheduler = createScheduler(deps.store, (pipelineId) => {
    if (runner.isRunning(pipelineId)) return;
    // A pipeline deleted between ticks makes run() throw; the next syncSchedules() drops its timer.
    runner.run(pipelineId, 'schedule').catch(() => {});
  });

  return {
    validate: (draft) => validatePipeline(deps, draft),
    preview: (req) => previewPipeline(deps, req),
    run: runner.run,
    syncSchedules: scheduler.sync,
    stop: scheduler.stop,
  };
}
