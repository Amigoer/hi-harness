import { FeedbackToast } from '../../ui/result-toast.js';
import { t } from '../../i18n/locale.js';
import { useState } from 'react';
import type { Task, TaskTimeInput } from '@hi-harness/contracts';
import type { GoalEditResult, TaskPatchInput } from '@hi-harness/client-sdk';
import { taskTimeChanges, taskTimeParts } from './task-time.js';
import { TextArea } from '@heroui/react/textarea';

export type TaskSaveResult = GoalEditResult<Task> | GoalEditResult<{ status: 'deleted' }>;
export interface TaskActions {
  create(input: {
    worker: Task['worker'];
    title: string;
    description: string;
    doneWhen: readonly string[];
    dependsOn: readonly string[];
    checkAt?: TaskTimeInput | null;
    dueAt?: TaskTimeInput | null;
  }): Promise<GoalEditResult<Task>>;
  update(task: Task, patch: TaskPatchInput): Promise<GoalEditResult<Task>>;
  remove(task: Task): Promise<GoalEditResult<{ status: 'deleted' }>>;
}
export function taskEditFailure(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  if (code === 'conflict') return t('desktop.task.changed');
  if (code === 'invalid_dependency') return t('desktop.task.dependencyCycle');
  return t('desktop.task.updateUnconfirmed');
}
export function taskFields(task?: Task) {
  return {
    title: task?.title ?? '',
    description: task?.description ?? '',
    state: task?.state ?? 'open',
    worker: task?.worker ?? ('' as const),
    dependsOn: task?.dependsOn ?? [],
    checkAt: taskTimeParts(task?.checkAt ?? null),
    dueAt: taskTimeParts(task?.dueAt ?? null),
  };
}
export type TaskFields = ReturnType<typeof taskFields>;
export function taskInput(task: Task | undefined, fields: TaskFields) {
  if (!fields.worker) throw new Error('missing_assignee');
  return {
    worker: fields.worker,
    title: fields.title.trim(),
    description: fields.description.trim(),
    dependsOn: fields.dependsOn,
    ...taskTimeChanges(task, fields),
  };
}
/** Each criteria edit uses the existing one-operation, revision-bound list contract. */
export function TaskConditions({
  task,
  actions,
  onSaved,
}: {
  task: Task;
  actions: TaskActions;
  onSaved(result: TaskSaveResult): void;
}) {
  const [edit, setEdit] = useState<{ number: number; text: string; task: Task }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  async function submit(remove = false) {
    if (!edit || busy || error) return;
    setBusy(true);
    try {
      const doneWhen = remove
        ? { remove: [edit.number] }
        : edit.number === 0
          ? { append: [edit.text.trim()] }
          : { replace: [{ number: edit.number, text: edit.text.trim() }] };
      onSaved(await actions.update(edit.task, { doneWhen }));
      setEdit(undefined);
    } catch (cause) {
      setError(taskEditFailure(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {task.doneWhen.length ? (
        <ol className="task-criterion-list">
          {task.doneWhen.map((text, i) => (
            <li key={i}>
              <button
                type="button"
                className="goal-criterion"
                disabled={!!edit}
                onClick={() => {
                  setEdit({ number: i + 1, text, task });
                  setError('');
                  setConfirmDelete(false);
                }}
              >
                {text}
                <span>{t('desktop.action.edit')}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <p>{t('desktop.task.unset')}</p>
      )}
      {!edit && (
        <button
          type="button"
          className="account-link"
          onClick={() => {
            setEdit({ number: 0, text: '', task });
            setError('');
            setConfirmDelete(false);
          }}
        >
          {t('desktop.task.addCriterion')}
        </button>
      )}
      {edit && (
        <form
          className="goal-task-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label>
            {t('desktop.task.criteria')}
            <TextArea
              variant="secondary"
              fullWidth
              autoFocus
              rows={2}
              value={edit.text}
              disabled={busy}
              onChange={(e) => setEdit({ ...edit, text: e.target.value })}
            />
          </label>
          {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
          <div className="goal-rule-actions">
            {!!edit.number && (
              <button
                type="button"
                className="pill goal-rule-delete"
                disabled={busy || !!error}
                onClick={() => (confirmDelete ? void submit(true) : setConfirmDelete(true))}
              >
                {confirmDelete ? t('desktop.task.confirmDeletion') : t('desktop.action.delete')}
              </button>
            )}
            <button
              type="button"
              className="pill"
              disabled={busy}
              onClick={() => setEdit(undefined)}
            >
              {t('desktop.action.cancel')}
            </button>
            <button
              type="submit"
              className="pill primary"
              disabled={busy || !!error || !edit.text.trim()}
            >
              {t('desktop.action.save')}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
