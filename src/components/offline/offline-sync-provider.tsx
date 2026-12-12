'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { OfflineDB } from '@/lib/offline/db';
import { createAppSyncTransport } from '@/lib/offline/firestore-transport';
import { OfflineSyncEngine } from '@/lib/offline/sync-engine';
import type {
  CachedCourse,
  ConflictLogEntry,
  CourseProgressPayload,
  OfflineSyncSnapshot,
  QuizAttemptPayload,
  SyncRunResult,
} from '@/lib/offline/types';
import type { Course } from '@/lib/types';

interface SyncManagerLike {
  register(tag: string): Promise<void>;
}

interface ServiceWorkerRegistrationWithSync extends ServiceWorkerRegistration {
  sync?: SyncManagerLike;
}

interface OfflineSyncContextValue {
  isOnline: boolean;
  isSyncing: boolean;
  swRegistered: boolean;
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  conflicts: ConflictLogEntry[];
  lastSyncedAt: number | null;
  lastError: string | null;
  syncNow: () => Promise<SyncRunResult>;
  saveCourseProgress: (payload: CourseProgressPayload) => Promise<void>;
  saveQuizAttempt: (payload: QuizAttemptPayload) => Promise<void>;
  clearConflicts: () => Promise<void>;
  cacheCourses: (courses: Course[]) => Promise<void>;
  getCachedCourses: () => Promise<CachedCourse[]>;
  getCachedCourse: (courseId: string) => Promise<CachedCourse | undefined>;
}

const EMPTY_SNAPSHOT: OfflineSyncSnapshot = {
  pendingCount: 0,
  failedCount: 0,
  conflictCount: 0,
  conflicts: [],
  lastSyncedAt: null,
  lastError: null,
};

const OfflineSyncContext = createContext<OfflineSyncContextValue | null>(null);

export function OfflineSyncProvider({ children }: { children: React.ReactNode }) {
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [swRegistered, setSwRegistered] = useState<boolean>(false);
  const [snapshot, setSnapshot] = useState<OfflineSyncSnapshot>(EMPTY_SNAPSHOT);

  const dbRef = useRef<OfflineDB | null>(null);
  const engineRef = useRef<OfflineSyncEngine | null>(null);

  const registerBackgroundSync = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    try {
      const registration = (await navigator.serviceWorker
        .ready) as ServiceWorkerRegistrationWithSync;
      if (registration.sync) {
        await registration.sync.register('gyansetu-offline-sync');
      }
    } catch {
      // Background Sync API is optional across browsers
    }
  }, []);

  if (!dbRef.current) {
    dbRef.current = new OfflineDB();
  }
  if (!engineRef.current) {
    engineRef.current = new OfflineSyncEngine({
      db: dbRef.current,
      transport: createAppSyncTransport(),
      conflictMode: 'smart-merge',
      onSyncRequested: registerBackgroundSync,
    });
  }

  const syncNow = useCallback(async (): Promise<SyncRunResult> => {
    const engine = engineRef.current;
    if (!engine || !dbRef.current?.isSupported()) {
      return { syncedCount: 0, conflictCount: 0, failedCount: 0, conflicts: [], errors: [] };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        syncedCount: 0,
        conflictCount: 0,
        failedCount: 0,
        conflicts: [],
        errors: ['Device is offline'],
      };
    }

    setIsSyncing(true);
    try {
      const result = await engine.syncNow();
      return result;
    } finally {
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    setIsOnline(navigator.onLine);

    const engine = engineRef.current;
    const db = dbRef.current;

    let unsubscribe: (() => void) | undefined;
    if (engine && db?.isSupported()) {
      unsubscribe = engine.subscribe((next) => {
        setSnapshot(next);
      });
      engine
        .getSnapshot()
        .then((initial) => setSnapshot(initial))
        .catch(() => undefined);
    }

    const handleOnline = () => {
      setIsOnline(true);
      void syncNow();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'GYANSETU_TRIGGER_SYNC') {
        void syncNow();
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then(() => {
          setSwRegistered(true);
        })
        .catch(() => {
          setSwRegistered(false);
        });

      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      unsubscribe?.();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [syncNow]);

  const saveCourseProgress = useCallback(
    async (payload: CourseProgressPayload) => {
      const engine = engineRef.current;
      if (!engine || !dbRef.current?.isSupported()) return;
      await engine.saveCourseProgress(payload);
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        void syncNow();
      }
    },
    [syncNow]
  );

  const saveQuizAttempt = useCallback(
    async (payload: QuizAttemptPayload) => {
      const engine = engineRef.current;
      if (!engine || !dbRef.current?.isSupported()) return;
      await engine.saveQuizAttempt(payload);
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        void syncNow();
      }
    },
    [syncNow]
  );

  const clearConflicts = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !dbRef.current?.isSupported()) return;
    await engine.clearConflicts();
  }, []);

  const cacheCourses = useCallback(async (courses: Course[]) => {
    const db = dbRef.current;
    if (!db?.isSupported() || courses.length === 0) return;
    await db.cacheCourses(courses);
  }, []);

  const getCachedCourses = useCallback(async (): Promise<CachedCourse[]> => {
    const db = dbRef.current;
    if (!db?.isSupported()) return [];
    return db.getCachedCourses();
  }, []);

  const getCachedCourse = useCallback(
    async (courseId: string): Promise<CachedCourse | undefined> => {
      const db = dbRef.current;
      if (!db?.isSupported()) return undefined;
      return db.getCachedCourse(courseId);
    },
    []
  );

  const value = useMemo<OfflineSyncContextValue>(
    () => ({
      isOnline,
      isSyncing,
      swRegistered,
      pendingCount: snapshot.pendingCount,
      failedCount: snapshot.failedCount,
      conflictCount: snapshot.conflictCount,
      conflicts: snapshot.conflicts,
      lastSyncedAt: snapshot.lastSyncedAt,
      lastError: snapshot.lastError,
      syncNow,
      saveCourseProgress,
      saveQuizAttempt,
      clearConflicts,
      cacheCourses,
      getCachedCourses,
      getCachedCourse,
    }),
    [
      isOnline,
      isSyncing,
      swRegistered,
      snapshot,
      syncNow,
      saveCourseProgress,
      saveQuizAttempt,
      clearConflicts,
      cacheCourses,
      getCachedCourses,
      getCachedCourse,
    ]
  );

  return <OfflineSyncContext.Provider value={value}>{children}</OfflineSyncContext.Provider>;
}

export function useOfflineSync(): OfflineSyncContextValue {
  const ctx = useContext(OfflineSyncContext);
  if (!ctx) {
    throw new Error('useOfflineSync must be used within an OfflineSyncProvider');
  }
  return ctx;
}
