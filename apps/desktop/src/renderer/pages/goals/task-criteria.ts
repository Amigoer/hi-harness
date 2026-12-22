import type { TaskPatchInput } from '@hi-harness/client-sdk';

// The service accepts a single kind of list edit per revision.
export function criterionEdits(before: readonly string[], after: readonly string[]) {
  const changes: NonNullable<TaskPatchInput['doneWhen']>[] = [];
  const replace = after
    .slice(0, before.length)
    .flatMap((text, i) => (before[i] === text ? [] : [{ number: i + 1, text }]));
  if (replace.length) changes.push({ replace });
  if (after.length > before.length) changes.push({ append: after.slice(before.length) });
  if (after.length < before.length)
    changes.push({ remove: before.slice(after.length).map((_, i) => after.length + 1 + i) });
  return changes;
}
