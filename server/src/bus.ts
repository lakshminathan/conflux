import type { ServerEvent } from '@conflux/shared';
import type { EventBus } from './contracts.ts';

export function createBus(): EventBus {
  const listeners = new Set<(event: ServerEvent) => void>();
  return {
    publish(event) {
      // Copy first: a listener may unsubscribe (or publish) while we iterate.
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch (err) {
          console.error('[bus] listener failed:', err);
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
