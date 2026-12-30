import type { Store } from '../contracts.ts';

export const MIN_INTERVAL_SEC = 2;
/** Node timers overflow (and fire after 1 ms) beyond 2^31 − 1 ms, about 24.8 days. */
const MAX_TIMER_MS = 2 ** 31 - 1;

interface Entry {
  intervalSec: number;
  /** When the next tick is due (epoch ms). */
  due: number;
  timer: NodeJS.Timeout;
}

export function createScheduler(store: Store, tick: (pipelineId: string) => void) {
  const timers = new Map<string, Entry>();

  /** Sleeps towards the due time in steps the timer can represent, so any interval length works. */
  function arm(id: string, entry: Entry): void {
    entry.timer = setTimeout(() => {
      if (timers.get(id) !== entry) return;
      const now = Date.now();
      if (now >= entry.due) {
        entry.due += entry.intervalSec * 1000;
        if (entry.due <= now) entry.due = now + entry.intervalSec * 1000;
        arm(id, entry);
        tick(id);
      } else {
        arm(id, entry);
      }
    }, Math.min(Math.max(entry.due - Date.now(), 0), MAX_TIMER_MS));
    entry.timer.unref();
  }

  function sync(): void {
    const wanted = new Map<string, number>();
    for (const p of store.listPipelines()) {
      if (!p.enabled || p.schedule?.mode !== 'interval') continue;
      const requested = Number(p.schedule.intervalSec);
      wanted.set(p.id, Math.max(MIN_INTERVAL_SEC, Number.isFinite(requested) ? requested : 60));
    }
    for (const [id, entry] of timers) {
      if (wanted.get(id) !== entry.intervalSec) {
        clearTimeout(entry.timer);
        timers.delete(id);
      }
    }
    for (const [id, intervalSec] of wanted) {
      if (timers.has(id)) continue;
      const entry = { intervalSec, due: Date.now() + intervalSec * 1000 } as Entry;
      timers.set(id, entry);
      arm(id, entry);
    }
  }

  function stop(): void {
    for (const entry of timers.values()) clearTimeout(entry.timer);
    timers.clear();
  }

  return { sync, stop, scheduled: () => new Map([...timers].map(([id, e]) => [id, e.intervalSec])) };
}
