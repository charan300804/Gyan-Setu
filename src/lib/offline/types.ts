import type { Course } from '@/lib/types';

export type OfflineEntityType = 'course_progress' | 'quiz_attempt' | 'student_note';

export type RecordSyncStatus = 'synced' | 'pending' | 'conflict';

export type SyncQueueStatus = 'pending' | 'syncing' | 'failed' | 'synced';

export type ConflictResolutionStrategy =
  | 'last-write-wins-local'
  | 'last-write-wins-remote'
  | 'field-merge';

export type ConflictResolutionMode = 'smart-merge' | 'lww';

export interface CourseProgressPayload {
  courseId: string;
  studentId: string;
  title?: string;
  progress: number;
  completedModules: number;
  completedModuleIds?: string[];
  lastModuleIndex?: number;
  notes?: string;
}

export interface QuizAttemptPayload {
  quizId: string;
  courseId: string;
  studentId: string;
  score: number;
  bestScore?: number;
  totalQuestions: number;
  attempts?: number;
  completedAt: number;
  answers?: Record<string, string>;
}

export interface OfflineRecord<T extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  entityType: OfflineEntityType;
  entityId: string;
  data: T;
  version: number;
  updatedAt: number;
  syncStatus: RecordSyncStatus;
}

export interface SyncQueueItem {
  id: string;
  recordKey: string;
  entityType: OfflineEntityType;
  entityId: string;
  operation: 'upsert';
  payload: Record<string, unknown>;
  baseVersion: number;
  localVersion: number;
  clientUpdatedAt: number;
  retryCount: number;
  status: SyncQueueStatus;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ConflictLogEntry {
  id: string;
  recordKey: string;
  entityType: OfflineEntityType;
  entityId: string;
  localVersion: number;
  remoteVersion: number;
  localUpdatedAt: number;
  remoteUpdatedAt: number;
  localData: Record<string, unknown>;
  remoteData: Record<string, unknown>;
  resolvedData: Record<string, unknown>;
  strategy: ConflictResolutionStrategy;
  reason: string;
  detectedAt: number;
  resolvedAt: number;
}

export interface RemoteRecord {
  entityType: OfflineEntityType;
  entityId: string;
  data: Record<string, unknown>;
  version: number;
  updatedAt: number;
}

export interface SyncTransport {
  fetchRemote(entityType: OfflineEntityType, entityId: string): Promise<RemoteRecord | null>;
  pushRemote(record: RemoteRecord): Promise<RemoteRecord>;
}

export interface SyncRunResult {
  syncedCount: number;
  conflictCount: number;
  failedCount: number;
  conflicts: ConflictLogEntry[];
  errors: string[];
}

export interface OfflineSyncSnapshot {
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
  conflicts: ConflictLogEntry[];
  lastSyncedAt: number | null;
  lastError: string | null;
}

export interface CachedCourse extends Course {
  cachedAt: number;
}
