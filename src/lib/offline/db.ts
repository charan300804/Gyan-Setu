import type { Course } from '@/lib/types';
import type {
  CachedCourse,
  ConflictLogEntry,
  OfflineEntityType,
  OfflineRecord,
  SyncQueueItem,
} from './types';

export const OFFLINE_DB_NAME = 'gyansetu-offline-db';
export const OFFLINE_DB_VERSION = 1;

export const STORE_RECORDS = 'records';
export const STORE_SYNC_QUEUE = 'syncQueue';
export const STORE_CONFLICTS = 'conflicts';
export const STORE_COURSES_CACHE = 'coursesCache';

export function makeRecordKey(entityType: OfflineEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export class OfflineDB {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly dbName: string;
  private readonly idbFactory: IDBFactory | undefined;

  constructor(options?: { dbName?: string; idbFactory?: IDBFactory }) {
    this.dbName = options?.dbName ?? OFFLINE_DB_NAME;
    this.idbFactory =
      options?.idbFactory ?? (typeof indexedDB !== 'undefined' ? indexedDB : undefined);
  }

  public isSupported(): boolean {
    return Boolean(this.idbFactory);
  }

  public open(): Promise<IDBDatabase> {
    if (!this.idbFactory) {
      return Promise.reject(new Error('IndexedDB is not available in this environment.'));
    }

    if (!this.dbPromise) {
      const factory = this.idbFactory;
      this.dbPromise = new Promise((resolve, reject) => {
        const request = factory.open(this.dbName, OFFLINE_DB_VERSION);

        request.onupgradeneeded = () => {
          const db = request.result;

          if (!db.objectStoreNames.contains(STORE_RECORDS)) {
            const store = db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
            store.createIndex('entityType', 'entityType', { unique: false });
            store.createIndex('syncStatus', 'syncStatus', { unique: false });
            store.createIndex('updatedAt', 'updatedAt', { unique: false });
          }

          if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
            const store = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id' });
            store.createIndex('status', 'status', { unique: false });
            store.createIndex('createdAt', 'createdAt', { unique: false });
            store.createIndex('recordKey', 'recordKey', { unique: false });
          }

          if (!db.objectStoreNames.contains(STORE_CONFLICTS)) {
            const store = db.createObjectStore(STORE_CONFLICTS, { keyPath: 'id' });
            store.createIndex('resolvedAt', 'resolvedAt', { unique: false });
            store.createIndex('recordKey', 'recordKey', { unique: false });
          }

          if (!db.objectStoreNames.contains(STORE_COURSES_CACHE)) {
            const store = db.createObjectStore(STORE_COURSES_CACHE, { keyPath: 'id' });
            store.createIndex('language', 'language', { unique: false });
          }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error(`Failed to open IndexedDB "${this.dbName}"`));
      });
    }

    return this.dbPromise;
  }

  public async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }

  // --- Records Store ---

  public async putRecord<T extends Record<string, unknown>>(
    record: OfflineRecord<T>
  ): Promise<OfflineRecord<T>> {
    const db = await this.open();
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).put(record);
    await transactionDone(tx);
    return record;
  }

  public async getRecord<T extends Record<string, unknown> = Record<string, unknown>>(
    id: string
  ): Promise<OfflineRecord<T> | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const result = await requestToPromise(tx.objectStore(STORE_RECORDS).get(id));
    return result as OfflineRecord<T> | undefined;
  }

  public async getAllRecords(entityType?: OfflineEntityType): Promise<OfflineRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_RECORDS, 'readonly');
    const store = tx.objectStore(STORE_RECORDS);
    const results = entityType
      ? await requestToPromise(store.index('entityType').getAll(entityType))
      : await requestToPromise(store.getAll());
    return results as OfflineRecord[];
  }

  public async deleteRecord(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_RECORDS, 'readwrite');
    tx.objectStore(STORE_RECORDS).delete(id);
    await transactionDone(tx);
  }

  // --- Sync Queue Store ---

  public async putQueueItem(item: SyncQueueItem): Promise<SyncQueueItem> {
    const db = await this.open();
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
    tx.objectStore(STORE_SYNC_QUEUE).put(item);
    await transactionDone(tx);
    return item;
  }

  public async getQueueItem(id: string): Promise<SyncQueueItem | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
    const result = await requestToPromise(tx.objectStore(STORE_SYNC_QUEUE).get(id));
    return result as SyncQueueItem | undefined;
  }

  public async getAllQueueItems(): Promise<SyncQueueItem[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
    const items = (await requestToPromise(
      tx.objectStore(STORE_SYNC_QUEUE).getAll()
    )) as SyncQueueItem[];
    return items.sort((a, b) => a.createdAt - b.createdAt);
  }

  public async getPendingQueueItems(): Promise<SyncQueueItem[]> {
    const all = await this.getAllQueueItems();
    return all.filter((item) => item.status === 'pending' || item.status === 'failed');
  }

  public async findActiveQueueItemByRecordKey(
    recordKey: string
  ): Promise<SyncQueueItem | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
    const items = (await requestToPromise(
      tx.objectStore(STORE_SYNC_QUEUE).index('recordKey').getAll(recordKey)
    )) as SyncQueueItem[];
    return items.find((item) => item.status === 'pending' || item.status === 'failed');
  }

  public async removeQueueItem(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
    tx.objectStore(STORE_SYNC_QUEUE).delete(id);
    await transactionDone(tx);
  }

  // --- Conflict Log Store ---

  public async addConflictLog(entry: ConflictLogEntry): Promise<ConflictLogEntry> {
    const db = await this.open();
    const tx = db.transaction(STORE_CONFLICTS, 'readwrite');
    tx.objectStore(STORE_CONFLICTS).put(entry);
    await transactionDone(tx);
    return entry;
  }

  public async getConflictLogs(): Promise<ConflictLogEntry[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_CONFLICTS, 'readonly');
    const entries = (await requestToPromise(
      tx.objectStore(STORE_CONFLICTS).getAll()
    )) as ConflictLogEntry[];
    return entries.sort((a, b) => b.resolvedAt - a.resolvedAt);
  }

  public async clearConflictLogs(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_CONFLICTS, 'readwrite');
    tx.objectStore(STORE_CONFLICTS).clear();
    await transactionDone(tx);
  }

  // --- Courses Cache Store ---

  public async cacheCourses(courses: Course[], now = Date.now()): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_COURSES_CACHE, 'readwrite');
    const store = tx.objectStore(STORE_COURSES_CACHE);
    for (const course of courses) {
      const cached: CachedCourse = { ...course, cachedAt: now };
      store.put(cached);
    }
    await transactionDone(tx);
  }

  public async getCachedCourses(): Promise<CachedCourse[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_COURSES_CACHE, 'readonly');
    return (await requestToPromise(
      tx.objectStore(STORE_COURSES_CACHE).getAll()
    )) as CachedCourse[];
  }

  public async getCachedCourse(courseId: string): Promise<CachedCourse | undefined> {
    const db = await this.open();
    const tx = db.transaction(STORE_COURSES_CACHE, 'readonly');
    const result = await requestToPromise(tx.objectStore(STORE_COURSES_CACHE).get(courseId));
    return result as CachedCourse | undefined;
  }
}
