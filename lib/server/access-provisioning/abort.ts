import 'server-only'

/**
 * Adds an AbortSignal to every request a fetch-like function makes, so a timed-out
 * write stops on the wire instead of finishing after the caller has moved on.
 */
export function withAbortSignal<Init extends { signal?: AbortSignal | null } | undefined, Result>(
  fetchFn: (input: string, init?: Init) => Promise<Result>,
  signal: AbortSignal | undefined,
): (input: string, init?: Init) => Promise<Result> {
  if (!signal) return fetchFn
  return (input, init) => {
    if (signal.aborted) return Promise.reject(signal.reason)
    // A request-specific signal is kept: both must allow the request.
    const combined = init?.signal ? AbortSignal.any([signal, init.signal]) : signal
    return fetchFn(input, { ...(init ?? {}), signal: combined } as Init)
  }
}

/** True when a thrown error comes from an aborted or timed-out request. */
export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  const name = (error as { name?: unknown } | null)?.name
  return name === "AbortError" || name === "TimeoutError"
}
