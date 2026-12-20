import { Hooks, HookPoint, NO_HOOKS } from '../application/hooks';

export interface PauseHandle {
  /** Resolves when a caller reached the point. */
  reached: Promise<void>;
  release(): void;
}

/** Test-side control of the pause points of R§19 (T011). */
export interface HooksController extends Hooks {
  /** `throwOnRelease`: the caller throws this error once released (a failure after the pause). */
  pause(point: HookPoint, opts?: { instance?: string; times?: number; throwOnRelease?: Error }): PauseHandle;
  /** Makes the point throw once (e.g. a failure after commit). */
  failOnce(point: HookPoint, error: Error, opts?: { instance?: string }): void;
  reset(): void;
}

interface Pending {
  point: HookPoint;
  instance?: string;
  remaining: number;
  gate: Promise<void>;
  open: () => void;
  signalReached: () => void;
  throwOnRelease?: Error;
}

interface Failure {
  point: HookPoint;
  instance?: string;
  error: Error;
}

const matches = (p: { point: HookPoint; instance?: string }, point: HookPoint, instance?: string): boolean =>
  p.point === point && (p.instance === undefined || p.instance === instance);

/**
 * Named pause points (R§19). Enabled only when NODE_ENV=test; otherwise every point is a no-op.
 * A pause is one-shot unless `times` says otherwise, and can be scoped to one instance (e.g. `relay-b`).
 */
export function createHooks(enabled: boolean): HooksController {
  let pending: Pending[] = [];
  /** Every pause created since the last reset, also ones already reached (so reset can release them). */
  let created: Pending[] = [];
  let failures: Failure[] = [];

  const controller: HooksController = {
    async point(name, instance) {
      if (!enabled) return;
      const failIndex = failures.findIndex((f) => matches(f, name, instance));
      if (failIndex >= 0) {
        const [failure] = failures.splice(failIndex, 1);
        throw failure.error;
      }
      const p = pending.find((x) => matches(x, name, instance));
      if (!p) return;
      p.remaining -= 1;
      if (p.remaining <= 0) pending = pending.filter((x) => x !== p);
      p.signalReached();
      await p.gate;
      if (p.throwOnRelease) throw p.throwOnRelease;
    },
    pause(point, opts = {}) {
      let open!: () => void;
      let signalReached!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      const reached = new Promise<void>((r) => (signalReached = r));
      const entry: Pending = {
        point,
        instance: opts.instance,
        remaining: opts.times ?? 1,
        gate,
        open,
        signalReached,
        throwOnRelease: opts.throwOnRelease,
      };
      pending.push(entry);
      created.push(entry);
      return { reached, release: open };
    },
    failOnce(point, error, opts = {}) {
      failures.push({ point, instance: opts.instance, error });
    },
    reset() {
      for (const p of created) p.open();
      pending = [];
      created = [];
      failures = [];
    },
  };
  return enabled ? controller : { ...controller, point: NO_HOOKS.point };
}
