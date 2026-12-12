import { describe, it, expect } from 'vitest';
import { hasVersionConflict, resolveConflict } from '@/lib/offline/conflict-resolver';

describe('Conflict Detection & Resolution', () => {
  it('detects conflicts only when remote version exceeds local baseVersion', () => {
    expect(hasVersionConflict({ baseVersion: 0 }, null)).toBe(false);
    expect(
      hasVersionConflict(
        { baseVersion: 2 },
        { entityType: 'course_progress', entityId: 'c1', data: {}, version: 2, updatedAt: 1000 }
      )
    ).toBe(false);
    expect(
      hasVersionConflict(
        { baseVersion: 2 },
        { entityType: 'course_progress', entityId: 'c1', data: {}, version: 3, updatedAt: 1000 }
      )
    ).toBe(true);
  });

  it('merges course_progress monotonically without losing completed modules or progress', () => {
    const outcome = resolveConflict({
      recordKey: 'course_progress:stu-1__diglit-1',
      entityType: 'course_progress',
      entityId: 'stu-1__diglit-1',
      localData: {
        courseId: 'diglit-1',
        progress: 75,
        completedModules: 3,
        completedModuleIds: ['m1', 'm2', 'm3'],
        notes: 'Finished module 3 offline',
      },
      localVersion: 2,
      localUpdatedAt: 5000,
      remote: {
        entityType: 'course_progress',
        entityId: 'stu-1__diglit-1',
        data: {
          courseId: 'diglit-1',
          progress: 50,
          completedModules: 2,
          completedModuleIds: ['m1', 'm4'],
          notes: 'Teacher synced m4',
        },
        version: 3,
        updatedAt: 6000,
      },
      mode: 'smart-merge',
      now: 7000,
    });

    expect(outcome.strategy).toBe('field-merge');
    expect(outcome.shouldPushToRemote).toBe(true);
    expect(outcome.resolvedVersion).toBe(4);
    expect(outcome.resolvedData.progress).toBe(75);
    expect(outcome.resolvedData.completedModules).toBe(4);
    expect(outcome.resolvedData.completedModuleIds).toEqual(
      expect.arrayContaining(['m1', 'm2', 'm3', 'm4'])
    );
    // Remote timestamp (6000) is newer than local (5000), so LWW metadata picks remote notes
    expect(outcome.resolvedData.notes).toBe('Teacher synced m4');
    expect(outcome.conflictEntry.strategy).toBe('field-merge');
    expect(outcome.conflictEntry.resolvedAt).toBe(7000);
  });

  it('merges quiz_attempt keeping highest bestScore and incrementing attempts', () => {
    const outcome = resolveConflict({
      recordKey: 'quiz_attempt:stu-1__quiz-1',
      entityType: 'quiz_attempt',
      entityId: 'stu-1__quiz-1',
      localData: { quizId: 'quiz-1', score: 3, totalQuestions: 5, attempts: 1 },
      localVersion: 2,
      localUpdatedAt: 9000,
      remote: {
        entityType: 'quiz_attempt',
        entityId: 'stu-1__quiz-1',
        data: { quizId: 'quiz-1', score: 5, bestScore: 5, totalQuestions: 5, attempts: 2 },
        version: 2,
        updatedAt: 8000,
      },
      mode: 'smart-merge',
      now: 10000,
    });

    expect(outcome.strategy).toBe('field-merge');
    expect(outcome.resolvedData.bestScore).toBe(5);
    expect(outcome.resolvedData.score).toBe(3); // Local attempt is newer
    expect(outcome.resolvedData.attempts).toBe(3);
  });

  it('applies last-write-wins-local when local timestamp is newer in LWW mode', () => {
    const outcome = resolveConflict({
      recordKey: 'student_note:stu-1__n1',
      entityType: 'student_note',
      entityId: 'stu-1__n1',
      localData: { text: 'Updated locally' },
      localVersion: 2,
      localUpdatedAt: 5000,
      remote: {
        entityType: 'student_note',
        entityId: 'stu-1__n1',
        data: { text: 'Older remote note' },
        version: 2,
        updatedAt: 4000,
      },
      mode: 'lww',
      now: 6000,
    });

    expect(outcome.strategy).toBe('last-write-wins-local');
    expect(outcome.shouldPushToRemote).toBe(true);
    expect(outcome.resolvedData.text).toBe('Updated locally');
    expect(outcome.resolvedVersion).toBe(3);
  });

  it('applies last-write-wins-remote when remote timestamp is newer in LWW mode', () => {
    const outcome = resolveConflict({
      recordKey: 'student_note:stu-1__n1',
      entityType: 'student_note',
      entityId: 'stu-1__n1',
      localData: { text: 'Stale local note' },
      localVersion: 2,
      localUpdatedAt: 3000,
      remote: {
        entityType: 'student_note',
        entityId: 'stu-1__n1',
        data: { text: 'Newer remote note' },
        version: 4,
        updatedAt: 6000,
      },
      mode: 'lww',
      now: 7000,
    });

    expect(outcome.strategy).toBe('last-write-wins-remote');
    expect(outcome.shouldPushToRemote).toBe(false);
    expect(outcome.resolvedData.text).toBe('Newer remote note');
    expect(outcome.resolvedVersion).toBe(4);
  });
});
