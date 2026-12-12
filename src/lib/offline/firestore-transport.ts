import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '@/lib/firebase';
import type { OfflineEntityType, RemoteRecord, SyncTransport } from './types';

function firestoreDocId(entityType: OfflineEntityType, entityId: string): string {
  return `${entityType}__${entityId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

class HttpApiSyncTransport implements SyncTransport {
  async fetchRemote(
    entityType: OfflineEntityType,
    entityId: string
  ): Promise<RemoteRecord | null> {
    const params = new URLSearchParams({ entityType, entityId });
    const response = await fetch(`/api/sync?${params.toString()}`, {
      method: 'GET',
      cache: 'no-store',
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`Sync fetch failed with HTTP ${response.status}`);
    }

    const body = (await response.json()) as { record: RemoteRecord | null };
    return body.record ?? null;
  }

  async pushRemote(record: RemoteRecord): Promise<RemoteRecord> {
    const response = await fetch('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    });

    if (!response.ok) {
      throw new Error(`Sync push failed with HTTP ${response.status}`);
    }

    const body = (await response.json()) as { record: RemoteRecord };
    return body.record;
  }
}

class HybridFirestoreSyncTransport implements SyncTransport {
  private readonly fallback = new HttpApiSyncTransport();

  private shouldUseFirestore(): boolean {
    return isFirebaseConfigured() && Boolean(auth.currentUser);
  }

  async fetchRemote(
    entityType: OfflineEntityType,
    entityId: string
  ): Promise<RemoteRecord | null> {
    if (!this.shouldUseFirestore()) {
      return this.fallback.fetchRemote(entityType, entityId);
    }

    try {
      const ref = doc(db, 'offlineSyncRecords', firestoreDocId(entityType, entityId));
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        return null;
      }
      const raw = snap.data();
      return {
        entityType,
        entityId,
        data: (raw.data as Record<string, unknown>) ?? {},
        version: typeof raw.version === 'number' ? raw.version : 1,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      };
    } catch {
      return this.fallback.fetchRemote(entityType, entityId);
    }
  }

  async pushRemote(record: RemoteRecord): Promise<RemoteRecord> {
    if (!this.shouldUseFirestore()) {
      return this.fallback.pushRemote(record);
    }

    try {
      const ref = doc(
        db,
        'offlineSyncRecords',
        firestoreDocId(record.entityType, record.entityId)
      );
      await setDoc(
        ref,
        {
          entityType: record.entityType,
          entityId: record.entityId,
          data: record.data,
          version: record.version,
          updatedAt: record.updatedAt,
          uid: auth.currentUser?.uid ?? null,
        },
        { merge: true }
      );
      return record;
    } catch {
      return this.fallback.pushRemote(record);
    }
  }
}

export function createAppSyncTransport(): SyncTransport {
  return new HybridFirestoreSyncTransport();
}
