import { NextRequest, NextResponse } from 'next/server';
import type { OfflineEntityType, RemoteRecord } from '@/lib/offline/types';

const VALID_ENTITY_TYPES: OfflineEntityType[] = [
  'course_progress',
  'quiz_attempt',
  'student_note',
];

const memoryStore = new Map<string, RemoteRecord>();

function storeKey(entityType: OfflineEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function isValidEntityType(value: unknown): value is OfflineEntityType {
  return typeof value === 'string' && VALID_ENTITY_TYPES.includes(value as OfflineEntityType);
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const entityType = searchParams.get('entityType');
  const entityId = searchParams.get('entityId');

  if (!isValidEntityType(entityType) || !entityId) {
    return NextResponse.json(
      { error: 'Valid entityType and entityId query parameters are required.' },
      { status: 400 }
    );
  }

  const record = memoryStore.get(storeKey(entityType, entityId)) ?? null;
  return NextResponse.json({ record });
}

export async function POST(request: NextRequest) {
  let body: Partial<RemoteRecord>;
  try {
    body = (await request.json()) as Partial<RemoteRecord>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 });
  }

  if (
    !isValidEntityType(body.entityType) ||
    typeof body.entityId !== 'string' ||
    !body.entityId ||
    typeof body.data !== 'object' ||
    body.data === null ||
    typeof body.version !== 'number'
  ) {
    return NextResponse.json({ error: 'Invalid sync record payload.' }, { status: 400 });
  }

  const record: RemoteRecord = {
    entityType: body.entityType,
    entityId: body.entityId,
    data: body.data as Record<string, unknown>,
    version: body.version,
    updatedAt: typeof body.updatedAt === 'number' ? body.updatedAt : Date.now(),
  };

  memoryStore.set(storeKey(record.entityType, record.entityId), record);
  return NextResponse.json({ record }, { status: 200 });
}
