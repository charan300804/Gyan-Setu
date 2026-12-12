import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  OfflineDB,
  makeRecordKey,
  STORE_RECORDS,
  STORE_SYNC_QUEUE,
  STORE_CONFLICTS,
  STORE_COURSES_CACHE,
} from '@/lib/offline/db';
import type { Course } from '@/lib/types';

describe('OfflineDB (IndexedDB store operations)', () => {
  let db: OfflineDB;

  beforeEach(() => {
    db = new OfflineDB({
      dbName: `gyansetu-test-${Math.random().toString(36).slice(2)}`,
      idbFactory: new IDBFactory(),
    });
  });

  afterEach(async () => {
    await db.close();
  });

  it('opens database and creates all required object stores', async () => {
    expect(db.isSupported()).toBe(true);
    const idb = await db.open();
    expect(idb.objectStoreNames.contains(STORE_RECORDS)).toBe(true);
    expect(idb.objectStoreNames.contains(STORE_SYNC_QUEUE)).toBe(true);
    expect(idb.objectStoreNames.contains(STORE_CONFLICTS)).toBe(true);
    expect(idb.objectStoreNames.contains(STORE_COURSES_CACHE)).toBe(true);
  });

  it('supports put, get, filter by entityType, and delete on records store', async () => {
    const progressKey = makeRecordKey('course_progress', 'stu-1__math-1');
    const quizKey = makeRecordKey('quiz_attempt', 'stu-1__quiz-1');

    await db.putRecord({
      id: progressKey,
      entityType: 'course_progress',
      entityId: 'stu-1__math-1',
      data: { progress: 60, completedModules: 3 },
      version: 1,
      updatedAt: 1000,
      syncStatus: 'pending',
    });

    await db.putRecord({
      id: quizKey,
      entityType: 'quiz_attempt',
      entityId: 'stu-1__quiz-1',
      data: { score: 4, totalQuestions: 5 },
      version: 1,
      updatedAt: 2000,
      syncStatus: 'synced',
    });

    const fetched = await db.getRecord(progressKey);
    expect(fetched?.data.progress).toBe(60);

    const onlyProgress = await db.getAllRecords('course_progress');
    expect(onlyProgress).toHaveLength(1);
    expect(onlyProgress[0].id).toBe(progressKey);

    await db.deleteRecord(progressKey);
    expect(await db.getRecord(progressKey)).toBeUndefined();
  });

  it('orders pending queue items chronologically and finds active items by recordKey', async () => {
    const recordKey = makeRecordKey('course_progress', 'stu-1__sci-1');

    await db.putQueueItem({
      id: 'q-2',
      recordKey,
      entityType: 'course_progress',
      entityId: 'stu-1__sci-1',
      operation: 'upsert',
      payload: { progress: 50 },
      baseVersion: 0,
      localVersion: 1,
      clientUpdatedAt: 2000,
      retryCount: 0,
      status: 'pending',
      createdAt: 2000,
      updatedAt: 2000,
    });

    await db.putQueueItem({
      id: 'q-1',
      recordKey: makeRecordKey('quiz_attempt', 'stu-1__quiz-1'),
      entityType: 'quiz_attempt',
      entityId: 'stu-1__quiz-1',
      operation: 'upsert',
      payload: { score: 5 },
      baseVersion: 0,
      localVersion: 1,
      clientUpdatedAt: 1000,
      retryCount: 1,
      status: 'failed',
      lastError: 'offline',
      createdAt: 1000,
      updatedAt: 1500,
    });

    const pending = await db.getPendingQueueItems();
    expect(pending.map((i) => i.id)).toEqual(['q-1', 'q-2']);

    const active = await db.findActiveQueueItemByRecordKey(recordKey);
    expect(active?.id).toBe('q-2');

    await db.removeQueueItem('q-2');
    expect(await db.findActiveQueueItemByRecordKey(recordKey)).toBeUndefined();
  });

  it('persists, sorts, and clears conflict log entries', async () => {
    await db.addConflictLog({
      id: 'c-old',
      recordKey: 'course_progress:stu-1__c1',
      entityType: 'course_progress',
      entityId: 'stu-1__c1',
      localVersion: 2,
      remoteVersion: 2,
      localUpdatedAt: 1000,
      remoteUpdatedAt: 1100,
      localData: { progress: 40 },
      remoteData: { progress: 60 },
      resolvedData: { progress: 60 },
      strategy: 'field-merge',
      reason: 'older conflict',
      detectedAt: 1200,
      resolvedAt: 1200,
    });

    await db.addConflictLog({
      id: 'c-new',
      recordKey: 'course_progress:stu-1__c2',
      entityType: 'course_progress',
      entityId: 'stu-1__c2',
      localVersion: 3,
      remoteVersion: 3,
      localUpdatedAt: 2000,
      remoteUpdatedAt: 2100,
      localData: { progress: 80 },
      remoteData: { progress: 50 },
      resolvedData: { progress: 80 },
      strategy: 'field-merge',
      reason: 'newer conflict',
      detectedAt: 2200,
      resolvedAt: 2200,
    });

    const logs = await db.getConflictLogs();
    expect(logs.map((l) => l.id)).toEqual(['c-new', 'c-old']);

    await db.clearConflictLogs();
    expect(await db.getConflictLogs()).toHaveLength(0);
  });

  it('caches and retrieves courses for offline access', async () => {
    const sampleCourses: Course[] = [
      {
        id: 'diglit-1',
        title: 'Basic Computer Use',
        language: 'English',
        description: 'Learn computer fundamentals.',
        modules: 4,
        imageId: 'course-computer',
        progress: 25,
        class: '6th A',
      },
      {
        id: 'math-1',
        title: 'Algebra Basics',
        language: 'Punjabi',
        description: 'Introductory algebra.',
        modules: 5,
        imageId: 'course-math',
        progress: 50,
        class: '6th A',
      },
    ];

    await db.cacheCourses(sampleCourses, 5000);
    const all = await db.getCachedCourses();
    expect(all).toHaveLength(2);
    expect(all[0].cachedAt).toBe(5000);

    const single = await db.getCachedCourse('diglit-1');
    expect(single?.title).toBe('Basic Computer Use');
  });
});
