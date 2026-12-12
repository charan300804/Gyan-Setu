import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { OfflineDB, makeRecordKey } from '@/lib/offline/db';
import { OfflineSyncEngine } from '@/lib/offline/sync-engine';
import type { OfflineEntityType, RemoteRecord, SyncTransport } from '@/lib/offline/types';

class InMemorySyncTransport implements SyncTransport {
  public records = new Map<string, RemoteRecord>();
  public failNext = false;

  private key(entityType: OfflineEntityType, entityId: string): string {
    return `${entityType}:${entityId}`;
  }

  async fetchRemote(
    entityType: OfflineEntityType,
    entityId: string
  ): Promise<RemoteRecord | null> {
    if (this.failNext) {
      throw new Error('Network unavailable');
    }
    return this.records.get(this.key(entityType, entityId)) ?? null;
  }

  async pushRemote(record: RemoteRecord): Promise<RemoteRecord> {
    if (this.failNext) {
      throw new Error('Network unavailable');
    }
    const stored: RemoteRecord = {
      ...record,
      data: { ...record.data },
    };
    this.records.set(this.key(record.entityType, record.entityId), stored);
    return stored;
  }
}

describe('OfflineSyncEngine (offline queue & conflict sync)', () => {
  let db: OfflineDB;
  let transport: InMemorySyncTransport;
  let clock: number;

  beforeEach(() => {
    clock = 10000;
    db = new OfflineDB({
      dbName: `gyansetu-sync-test-${Math.random().toString(36).slice(2)}`,
      idbFactory: new IDBFactory(),
    });
    transport = new InMemorySyncTransport();
  });

  afterEach(async () => {
    await db.close();
  });

  it('queues offline mutations, coalesces repeated edits, and syncs cleanly when online', async () => {
    const engine = new OfflineSyncEngine({
      db,
      transport,
      now: () => (clock += 100),
    });

    await engine.saveCourseProgress({
      studentId: 'stu-1',
      courseId: 'diglit-1',
      progress: 25,
      completedModules: 1,
    });

    // Second offline edit to the same course should coalesce into 1 queue item
    await engine.saveCourseProgress({
      studentId: 'stu-1',
      courseId: 'diglit-1',
      progress: 50,
      completedModules: 2,
    });

    const beforeSync = await engine.getSnapshot();
    expect(beforeSync.pendingCount).toBe(1);

    const result = await engine.syncNow();
    expect(result.syncedCount).toBe(1);
    expect(result.conflictCount).toBe(0);
    expect(result.failedCount).toBe(0);

    const afterSync = await engine.getSnapshot();
    expect(afterSync.pendingCount).toBe(0);
    expect(afterSync.lastSyncedAt).not.toBeNull();

    const record = await db.getRecord(makeRecordKey('course_progress', 'stu-1__diglit-1'));
    expect(record?.syncStatus).toBe('synced');
    expect(record?.data.progress).toBe(50);

    const remote = await transport.fetchRemote('course_progress', 'stu-1__diglit-1');
    expect(remote?.data.progress).toBe(50);
  });

  it('detects and resolves concurrent remote edits with field-merge and logs conflict', async () => {
    const engine = new OfflineSyncEngine({
      db,
      transport,
      conflictMode: 'smart-merge',
      now: () => (clock += 100),
    });

    // Initial synced version 1
    await engine.saveCourseProgress({
      studentId: 'stu-1',
      courseId: 'math-1',
      progress: 20,
      completedModules: 1,
      completedModuleIds: ['m1'],
    });
    await engine.syncNow();

    // Simulate another device updating remote to version 2 while this client is offline
    await transport.pushRemote({
      entityType: 'course_progress',
      entityId: 'stu-1__math-1',
      data: {
        studentId: 'stu-1',
        courseId: 'math-1',
        progress: 60,
        completedModules: 2,
        completedModuleIds: ['m1', 'm2'],
      },
      version: 2,
      updatedAt: clock + 50,
    });

    // Local client makes an offline edit branched from version 1
    await engine.saveCourseProgress({
      studentId: 'stu-1',
      courseId: 'math-1',
      progress: 40,
      completedModules: 2,
      completedModuleIds: ['m1', 'm3'],
    });

    const syncResult = await engine.syncNow();
    expect(syncResult.syncedCount).toBe(1);
    expect(syncResult.conflictCount).toBe(1);
    expect(syncResult.conflicts[0].strategy).toBe('field-merge');

    const resolvedLocal = await db.getRecord(makeRecordKey('course_progress', 'stu-1__math-1'));
    expect(resolvedLocal?.syncStatus).toBe('synced');
    expect(resolvedLocal?.data.progress).toBe(60);
    expect(resolvedLocal?.data.completedModuleIds).toEqual(
      expect.arrayContaining(['m1', 'm2', 'm3'])
    );

    const resolvedRemote = await transport.fetchRemote('course_progress', 'stu-1__math-1');
    expect(resolvedRemote?.version).toBe(3);
    expect(resolvedRemote?.data.progress).toBe(60);

    const snapshot = await engine.getSnapshot();
    expect(snapshot.conflictCount).toBe(1);

    await engine.clearConflicts();
    expect((await engine.getSnapshot()).conflictCount).toBe(0);
  });

  it('retains failed queue items on network outage and retries successfully once restored', async () => {
    const engine = new OfflineSyncEngine({
      db,
      transport,
      now: () => (clock += 100),
    });

    await engine.saveQuizAttempt({
      studentId: 'stu-1',
      quizId: 'quiz-1',
      courseId: 'diglit-1',
      score: 4,
      totalQuestions: 5,
      completedAt: clock,
    });

    // Simulate dropped connection during sync
    transport.failNext = true;
    const failedRun = await engine.syncNow();
    expect(failedRun.failedCount).toBe(1);
    expect(failedRun.syncedCount).toBe(0);

    const midSnapshot = await engine.getSnapshot();
    expect(midSnapshot.pendingCount).toBe(1);
    expect(midSnapshot.failedCount).toBe(1);
    expect(midSnapshot.lastError).toContain('Network unavailable');

    const queued = await db.getPendingQueueItems();
    expect(queued[0].retryCount).toBe(1);

    // Connectivity returns
    transport.failNext = false;
    const recoveredRun = await engine.syncNow();
    expect(recoveredRun.syncedCount).toBe(1);
    expect(recoveredRun.failedCount).toBe(0);
    expect((await engine.getSnapshot()).pendingCount).toBe(0);
  });
});
