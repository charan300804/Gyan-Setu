import { hasVersionConflict, resolveConflict } from './conflict-resolver';
import { makeRecordKey, OfflineDB } from './db';
import type {
  ConflictLogEntry,
  ConflictResolutionMode,
  CourseProgressPayload,
  OfflineEntityType,
  OfflineRecord,
  OfflineSyncSnapshot,
  QuizAttemptPayload,
  SyncQueueItem,
  SyncRunResult,
  SyncTransport,
} from './types';

export interface SyncEngineOptions {
  db: OfflineDB;
  transport: SyncTransport;
  conflictMode?: ConflictResolutionMode;
  now?: () => number;
  onSyncRequested?: () => Promise<void> | void;
}

type SnapshotListener = (snapshot: OfflineSyncSnapshot) => void;

export class OfflineSyncEngine {
  private readonly db: OfflineDB;
  private readonly transport: SyncTransport;
  private readonly conflictMode: ConflictResolutionMode;
  private readonly now: () => number;
  private readonly onSyncRequested?: () => Promise<void> | void;

  private listeners = new Set<SnapshotListener>();
  private syncingPromise: Promise<SyncRunResult> | null = null;
  private lastSyncedAt: number | null = null;
  private lastError: string | null = null;

  constructor(options: SyncEngineOptions) {
    this.db = options.db;
    this.transport = options.transport;
    this.conflictMode = options.conflictMode ?? 'smart-merge';
    this.now = options.now ?? (() => Date.now());
    this.onSyncRequested = options.onSyncRequested;
  }

  public subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public async getSnapshot(): Promise<OfflineSyncSnapshot> {
    const [queueItems, conflicts] = await Promise.all([
      this.db.getAllQueueItems(),
      this.db.getConflictLogs(),
    ]);

    const pendingCount = queueItems.filter(
      (item) => item.status === 'pending' || item.status === 'syncing'
    ).length;
    const failedCount = queueItems.filter((item) => item.status === 'failed').length;

    return {
      pendingCount: pendingCount + failedCount,
      failedCount,
      conflictCount: conflicts.length,
      conflicts,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError,
    };
  }

  private async emitSnapshot(): Promise<void> {
    if (this.listeners.size === 0) return;
    const snapshot = await this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  /**
   * Local-first write: persists immediately to IndexedDB `records` and enqueues
   * (or coalesces) a mutation in `syncQueue` while preserving the original
   * `baseVersion` for accurate conflict detection when connectivity returns.
   */
  public async saveRecord<T extends Record<string, unknown>>(
    entityType: OfflineEntityType,
    entityId: string,
    payload: T
  ): Promise<{ record: OfflineRecord<T>; queueItem: SyncQueueItem }> {
    const timestamp = this.now();
    const recordKey = makeRecordKey(entityType, entityId);
    const existingRecord = await this.db.getRecord<T>(recordKey);
    const existingQueueItem = await this.db.findActiveQueueItemByRecordKey(recordKey);

    const baseVersion = existingQueueItem
      ? existingQueueItem.baseVersion
      : (existingRecord?.version ?? 0);
    const nextLocalVersion = (existingRecord?.version ?? 0) + 1;

    const record: OfflineRecord<T> = {
      id: recordKey,
      entityType,
      entityId,
      data: { ...(existingRecord?.data ?? {}), ...payload } as T,
      version: nextLocalVersion,
      updatedAt: timestamp,
      syncStatus: 'pending',
    };

    await this.db.putRecord(record);

    const queueItem: SyncQueueItem = {
      id: existingQueueItem?.id ?? `q_${recordKey}_${timestamp}_${Math.random().toString(36).slice(2, 7)}`,
      recordKey,
      entityType,
      entityId,
      operation: 'upsert',
      payload: { ...record.data },
      baseVersion,
      localVersion: nextLocalVersion,
      clientUpdatedAt: timestamp,
      retryCount: existingQueueItem?.retryCount ?? 0,
      status: 'pending',
      createdAt: existingQueueItem?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    await this.db.putQueueItem(queueItem);
    await this.emitSnapshot();

    if (this.onSyncRequested) {
      try {
        await this.onSyncRequested();
      } catch {
        // Best-effort background sync registration
      }
    }

    return { record, queueItem };
  }

  public async saveCourseProgress(
    payload: CourseProgressPayload
  ): Promise<{ record: OfflineRecord<Record<string, unknown>>; queueItem: SyncQueueItem }> {
    const entityId = `${payload.studentId}__${payload.courseId}`;
    return this.saveRecord('course_progress', entityId, {
      ...payload,
    });
  }

  public async saveQuizAttempt(
    payload: QuizAttemptPayload
  ): Promise<{ record: OfflineRecord<Record<string, unknown>>; queueItem: SyncQueueItem }> {
    const entityId = `${payload.studentId}__${payload.quizId}`;
    return this.saveRecord('quiz_attempt', entityId, {
      ...payload,
    });
  }

  public async clearConflicts(): Promise<void> {
    await this.db.clearConflictLogs();
    await this.emitSnapshot();
  }

  /**
   * Drains all pending/failed mutations in chronological order, detecting and
   * resolving conflicts against remote state when connectivity is available.
   */
  public async syncNow(): Promise<SyncRunResult> {
    if (this.syncingPromise) {
      return this.syncingPromise;
    }

    this.syncingPromise = this.runSyncLoop().finally(() => {
      this.syncingPromise = null;
    });

    return this.syncingPromise;
  }

  private async runSyncLoop(): Promise<SyncRunResult> {
    const pendingItems = await this.db.getPendingQueueItems();
    const conflicts: ConflictLogEntry[] = [];
    const errors: string[] = [];
    let syncedCount = 0;
    let failedCount = 0;

    for (const item of pendingItems) {
      const syncingItem: SyncQueueItem = {
        ...item,
        status: 'syncing',
        updatedAt: this.now(),
      };
      await this.db.putQueueItem(syncingItem);

      try {
        const remote = await this.transport.fetchRemote(item.entityType, item.entityId);

        if (hasVersionConflict(item, remote) && remote) {
          const outcome = resolveConflict({
            recordKey: item.recordKey,
            entityType: item.entityType,
            entityId: item.entityId,
            localData: item.payload,
            localVersion: item.localVersion,
            localUpdatedAt: item.clientUpdatedAt,
            remote,
            mode: this.conflictMode,
            now: this.now(),
          });

          let finalVersion = outcome.resolvedVersion;
          let finalUpdatedAt = outcome.resolvedUpdatedAt;
          let finalData = outcome.resolvedData;

          if (outcome.shouldPushToRemote) {
            const pushed = await this.transport.pushRemote({
              entityType: item.entityType,
              entityId: item.entityId,
              data: outcome.resolvedData,
              version: outcome.resolvedVersion,
              updatedAt: outcome.resolvedUpdatedAt,
            });
            finalVersion = pushed.version;
            finalUpdatedAt = pushed.updatedAt;
            finalData = pushed.data;
          }

          await this.db.addConflictLog(outcome.conflictEntry);
          conflicts.push(outcome.conflictEntry);

          await this.db.putRecord({
            id: item.recordKey,
            entityType: item.entityType,
            entityId: item.entityId,
            data: finalData,
            version: finalVersion,
            updatedAt: finalUpdatedAt,
            syncStatus: 'synced',
          });

          await this.db.removeQueueItem(item.id);
          syncedCount += 1;
        } else {
          const nextVersion = Math.max(item.localVersion, (remote?.version ?? 0) + 1);
          const pushed = await this.transport.pushRemote({
            entityType: item.entityType,
            entityId: item.entityId,
            data: item.payload,
            version: nextVersion,
            updatedAt: item.clientUpdatedAt,
          });

          await this.db.putRecord({
            id: item.recordKey,
            entityType: item.entityType,
            entityId: item.entityId,
            data: pushed.data,
            version: pushed.version,
            updatedAt: pushed.updatedAt,
            syncStatus: 'synced',
          });

          await this.db.removeQueueItem(item.id);
          syncedCount += 1;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown sync error';
        errors.push(`${item.recordKey}: ${message}`);
        failedCount += 1;

        await this.db.putQueueItem({
          ...item,
          status: 'failed',
          retryCount: item.retryCount + 1,
          lastError: message,
          updatedAt: this.now(),
        });
      }
    }

    if (failedCount === 0 && pendingItems.length > 0) {
      this.lastSyncedAt = this.now();
      this.lastError = null;
    } else if (errors.length > 0) {
      this.lastError = errors[0];
    }

    await this.emitSnapshot();

    return {
      syncedCount,
      conflictCount: conflicts.length,
      failedCount,
      conflicts,
      errors,
    };
  }
}
