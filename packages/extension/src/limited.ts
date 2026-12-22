/**
 * An outcome the agent is told about that isn't a failure of this extension or SQLTools, such as
 * a slow query or a password box the user closed. It is never sent as an error report.
 */
export class ExpectedError extends Error {}

/** SQLTools didn't answer in time: usually a slow query, not a bug. */
export class TimedOut extends ExpectedError {}

/** The agent cancelled the call or disconnected. */
export class Cancelled extends ExpectedError {
  constructor() {
    super('the agent cancelled the call');
  }
}

export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Cancelled();
}

/**
 * Runs `work` for at most `ms`, or until `signal` aborts. The signal `work` gets aborts in both
 * cases, so it can stop before its next step: nothing may start after the agent was told the
 * call failed.
 */
export async function limited<T>(ms: number, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  throwIfCancelled(signal);
  const stop = new AbortController();
  const stopped = new Promise<never>((_, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason as Error), { once: true });
  });
  const cancel = () => stop.abort(new Cancelled());
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => stop.abort(new TimedOut(`no answer from SQLTools after ${ms / 1000} s`)), ms);
  try {
    return await Promise.race([work(stop.signal), stopped]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
