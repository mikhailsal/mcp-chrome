/** How the background worker's build relates to the popup's build. */
export type WorkerBuild =
  | { kind: 'same' }
  | { kind: 'other'; timestamp: string }
  // A worker built before GET_BUILD_TIMESTAMP existed does not answer at all.
  | { kind: 'unknown' };

export function compareWorkerBuild(popupTimestamp: string, reply: unknown): WorkerBuild {
  const timestamp = (reply as { buildTimestamp?: unknown } | null | undefined)?.buildTimestamp;
  if (typeof timestamp !== 'string') return { kind: 'unknown' };
  return timestamp === popupTimestamp ? { kind: 'same' } : { kind: 'other', timestamp };
}
