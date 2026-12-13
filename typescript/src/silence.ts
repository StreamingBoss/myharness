import { DiagnosticError, failureDetails } from './failure.js';

/** How long a streaming model service may send nothing before its request is stopped. */
export const SILENCE_LIMIT_MS = 180_000;

/**
 * A limit on silence for a streamed answer, not on its length: a model that keeps thinking is never cut off, a dead
 * connection is. Only the time spent waiting for the service counts. Pass `signal` to fetch, and every wait to `heard`.
 */
export function silenceLimit(component: string, signal?: AbortSignal) {
  const controller = new AbortController();
  // The abort reason is what fetch and the stream reader reject with, so it carries the diagnostic.
  const silent = () => controller.abort(new DiagnosticError(failureDetails('The model service timed out: it sent nothing for too long.', 'model', component,
    'Check that the model service is still running, then retry.', SILENCE_LIMIT_MS)));
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    async heard<T>(pending: Promise<T>): Promise<T> {
      const timer = setTimeout(silent, SILENCE_LIMIT_MS);
      try { return await pending; } finally { clearTimeout(timer); }
    },
  };
}
export type SilenceLimit = ReturnType<typeof silenceLimit>;
