/**
 * Exclusive in-flight operation mutex protecting multi-step storage actions
 * (export, import, revision restore, Trash restore/purge, and record saves)
 * against double-submissions and interleaved race conditions.
 */

export class StorageBusyError extends Error {
  readonly activeOperation: string;

  constructor(activeOperation: string) {
    super(`Another storage operation is already in progress (${activeOperation}). Please wait for it to finish.`);
    this.name = 'StorageBusyError';
    this.activeOperation = activeOperation;
  }
}

let activeLabel: string | null = null;

export function getActiveStorageOperation(): string | null {
  return activeLabel;
}

export async function withStorageLock<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (activeLabel !== null) {
    throw new StorageBusyError(activeLabel);
  }
  activeLabel = label;
  try {
    return await fn();
  } finally {
    activeLabel = null;
  }
}
