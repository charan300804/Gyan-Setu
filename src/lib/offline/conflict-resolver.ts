import type {
  ConflictLogEntry,
  ConflictResolutionMode,
  ConflictResolutionStrategy,
  OfflineEntityType,
  RemoteRecord,
  SyncQueueItem,
} from './types';

export interface ConflictResolutionInput {
  recordKey: string;
  entityType: OfflineEntityType;
  entityId: string;
  localData: Record<string, unknown>;
  localVersion: number;
  localUpdatedAt: number;
  remote: RemoteRecord;
  mode?: ConflictResolutionMode;
  now?: number;
}

export interface ConflictResolutionOutcome {
  resolvedData: Record<string, unknown>;
  resolvedVersion: number;
  resolvedUpdatedAt: number;
  strategy: ConflictResolutionStrategy;
  shouldPushToRemote: boolean;
  conflictEntry: ConflictLogEntry;
}

/**
 * A conflict occurs when the remote record has advanced past the base version
 * the client originally branched from while offline.
 */
export function hasVersionConflict(
  item: Pick<SyncQueueItem, 'baseVersion'>,
  remote: RemoteRecord | null
): boolean {
  if (!remote) {
    return false;
  }
  return remote.version > item.baseVersion;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function resolveLastWriteWins(
  localData: Record<string, unknown>,
  localVersion: number,
  localUpdatedAt: number,
  remote: RemoteRecord
): {
  resolvedData: Record<string, unknown>;
  resolvedVersion: number;
  resolvedUpdatedAt: number;
  strategy: ConflictResolutionStrategy;
  shouldPushToRemote: boolean;
  reason: string;
} {
  const localWins =
    localUpdatedAt > remote.updatedAt ||
    (localUpdatedAt === remote.updatedAt && localVersion >= remote.version);

  if (localWins) {
    return {
      resolvedData: { ...remote.data, ...localData },
      resolvedVersion: Math.max(localVersion, remote.version) + 1,
      resolvedUpdatedAt: localUpdatedAt,
      strategy: 'last-write-wins-local',
      shouldPushToRemote: true,
      reason:
        localUpdatedAt > remote.updatedAt
          ? `Local edit (${localUpdatedAt}) is newer than remote (${remote.updatedAt}); kept local changes.`
          : `Timestamps tied (${localUpdatedAt}); local version v${localVersion} >= remote v${remote.version}.`,
    };
  }

  return {
    resolvedData: { ...remote.data },
    resolvedVersion: remote.version,
    resolvedUpdatedAt: remote.updatedAt,
    strategy: 'last-write-wins-remote',
    shouldPushToRemote: false,
    reason: `Remote edit (${remote.updatedAt}, v${remote.version}) is newer than local (${localUpdatedAt}, v${localVersion}); accepted remote state.`,
  };
}

function mergeCourseProgress(
  localData: Record<string, unknown>,
  localVersion: number,
  localUpdatedAt: number,
  remote: RemoteRecord
): {
  resolvedData: Record<string, unknown>;
  resolvedVersion: number;
  resolvedUpdatedAt: number;
  strategy: ConflictResolutionStrategy;
  shouldPushToRemote: boolean;
  reason: string;
} {
  const localIsNewer = localUpdatedAt >= remote.updatedAt;
  const base = localIsNewer
    ? { ...remote.data, ...localData }
    : { ...localData, ...remote.data };

  const localProgress = asNumber(localData.progress, 0);
  const remoteProgress = asNumber(remote.data.progress, 0);
  const mergedProgress = Math.min(100, Math.max(localProgress, remoteProgress));

  const localModules = asNumber(localData.completedModules, 0);
  const remoteModules = asNumber(remote.data.completedModules, 0);
  const mergedModules = Math.max(localModules, remoteModules);

  const mergedModuleIds = Array.from(
    new Set([
      ...asStringArray(remote.data.completedModuleIds),
      ...asStringArray(localData.completedModuleIds),
    ])
  );

  const resolvedData: Record<string, unknown> = {
    ...base,
    progress: mergedProgress,
    completedModules: Math.max(mergedModules, mergedModuleIds.length),
    ...(mergedModuleIds.length > 0 ? { completedModuleIds: mergedModuleIds } : {}),
  };

  return {
    resolvedData,
    resolvedVersion: Math.max(localVersion, remote.version) + 1,
    resolvedUpdatedAt: Math.max(localUpdatedAt, remote.updatedAt),
    strategy: 'field-merge',
    shouldPushToRemote: true,
    reason: `Merged course progress monotonically (progress=${mergedProgress}%, modules=${resolvedData.completedModules}) with LWW metadata (${localIsNewer ? 'local' : 'remote'} newer).`,
  };
}

function mergeQuizAttempt(
  localData: Record<string, unknown>,
  localVersion: number,
  localUpdatedAt: number,
  remote: RemoteRecord
): {
  resolvedData: Record<string, unknown>;
  resolvedVersion: number;
  resolvedUpdatedAt: number;
  strategy: ConflictResolutionStrategy;
  shouldPushToRemote: boolean;
  reason: string;
} {
  const localIsNewer = localUpdatedAt >= remote.updatedAt;
  const base = localIsNewer
    ? { ...remote.data, ...localData }
    : { ...localData, ...remote.data };

  const localScore = asNumber(localData.score, 0);
  const remoteScore = asNumber(remote.data.score, 0);
  const localBest = asNumber(localData.bestScore, localScore);
  const remoteBest = asNumber(remote.data.bestScore, remoteScore);
  const bestScore = Math.max(localScore, remoteScore, localBest, remoteBest);

  const localAttempts = asNumber(localData.attempts, 1);
  const remoteAttempts = asNumber(remote.data.attempts, 1);
  const totalAttempts = Math.max(localAttempts, remoteAttempts) + 1;

  const resolvedData: Record<string, unknown> = {
    ...base,
    bestScore,
    attempts: totalAttempts,
  };

  return {
    resolvedData,
    resolvedVersion: Math.max(localVersion, remote.version) + 1,
    resolvedUpdatedAt: Math.max(localUpdatedAt, remote.updatedAt),
    strategy: 'field-merge',
    shouldPushToRemote: true,
    reason: `Merged quiz attempts preserving bestScore=${bestScore} and latest attempt (${localIsNewer ? 'local' : 'remote'}).`,
  };
}

/**
 * Resolves a detected offline/remote conflict and builds an auditable ConflictLogEntry.
 */
export function resolveConflict(input: ConflictResolutionInput): ConflictResolutionOutcome {
  const {
    recordKey,
    entityType,
    entityId,
    localData,
    localVersion,
    localUpdatedAt,
    remote,
    mode = 'smart-merge',
    now = Date.now(),
  } = input;

  let resolution: {
    resolvedData: Record<string, unknown>;
    resolvedVersion: number;
    resolvedUpdatedAt: number;
    strategy: ConflictResolutionStrategy;
    shouldPushToRemote: boolean;
    reason: string;
  };

  if (mode === 'smart-merge' && entityType === 'course_progress') {
    resolution = mergeCourseProgress(localData, localVersion, localUpdatedAt, remote);
  } else if (mode === 'smart-merge' && entityType === 'quiz_attempt') {
    resolution = mergeQuizAttempt(localData, localVersion, localUpdatedAt, remote);
  } else {
    resolution = resolveLastWriteWins(localData, localVersion, localUpdatedAt, remote);
  }

  const conflictEntry: ConflictLogEntry = {
    id: `conflict_${recordKey}_${now}_${Math.random().toString(36).slice(2, 8)}`,
    recordKey,
    entityType,
    entityId,
    localVersion,
    remoteVersion: remote.version,
    localUpdatedAt,
    remoteUpdatedAt: remote.updatedAt,
    localData: { ...localData },
    remoteData: { ...remote.data },
    resolvedData: { ...resolution.resolvedData },
    strategy: resolution.strategy,
    reason: resolution.reason,
    detectedAt: now,
    resolvedAt: now,
  };

  return {
    resolvedData: resolution.resolvedData,
    resolvedVersion: resolution.resolvedVersion,
    resolvedUpdatedAt: resolution.resolvedUpdatedAt,
    strategy: resolution.strategy,
    shouldPushToRemote: resolution.shouldPushToRemote,
    conflictEntry,
  };
}
