import { FeedbackToast } from '../../ui/result-toast.js';
import { t } from '../../i18n/locale.js';
import { LoadingLabel } from '../../ui/loading.js';
import { useState } from 'react';
import type { Task, TaskTimeInput } from '@hi-harness/contracts';
import type { GoalEditResult, TaskPatchInput } from '@hi-harness/client-sdk';
import { CompleteItems } from './complete-items.js';
import { taskTimeChanges, taskTimeParts } from './task-time.js';
import { TaskDependencies } from './task-dependencies.js';
import { IconButton } from '../../ui/components.js';
import { Input } from '@heroui/react/input';
import { TextArea } from '@heroui/react/textarea';
import { UiSelect } from '../../ui/ui-select.js';
import { DateInput, TimeInput } from '../../ui/date-input.js';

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
export type TaskDrafts = Map<string, { original: Task; fields: TaskFields }>;

export function TaskEditor({
  drafts,
  task,
  tasks,
  actions,
  onSaved,
  onCancel,
}: {
  drafts?: TaskDrafts | undefined;
  task: Task | undefined;
  tasks: readonly Task[];
  actions: TaskActions;
  onSaved(result: TaskSaveResult): void;
  onCancel(): void;
}) {
  const [fields, setFields] = useState(
    () => (task && drafts?.get(task.taskId)?.fields) ?? taskFields(task),
  );
  const { title, description, state, worker, dependsOn, checkAt, dueAt } = fields;
  const [criteria, setCriteria] = useState<string[]>([]);
  function change(patch: Partial<TaskFields>) {
    if (patch.dependsOn && dependencyError) {
      setError('');
      setDependencyError(false);
    }
    const next = { ...fields, ...patch };
    setFields(next);
    if (task) drafts?.set(task.taskId, { original: task, fields: next });
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dependencyError, setDependencyError] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  async function submit(remove = false) {
    if (busy || error || !worker) return;
    setBusy(true);
    try {
      const input = taskInput(task, fields);
      const result =
        remove && task
          ? await actions.remove(task)
          : task
            ? await actions.update(task, { ...input, state })
            : await actions.create({
                ...input,
                doneWhen: criteria.map((x) => x.trim()).filter(Boolean),
              });
      onSaved(result);
    } catch (cause) {
      setDependencyError(cause instanceof Error && cause.message === 'invalid_dependency');
      setError(taskEditFailure(cause));
      if (confirming) throw cause;
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="goal-task-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (task && task.state !== 'done' && state === 'done') setConfirming(true);
        else void submit();
      }}
    >
      {confirming && task && (
        <CompleteItems
          items={[task]}
          onClose={() => setConfirming(false)}
          onConfirm={() => submit()}
        />
      )}
      <h4>{task ? t('desktop.task.edit') : t('desktop.task.add')}</h4>
      <label>
        {t('desktop.task.name')}
        <Input
          variant="secondary"
          fullWidth
          autoFocus
          value={title}
          disabled={busy}
          onChange={(event) => change({ title: event.target.value })}
        />
      </label>
      <UiSelect
        label={t('desktop.task.assignee')}
        placeholder={t('desktop.task.chooseAssignee')}
        required
        value={worker}
        options={[
          { value: 'human', label: t('desktop.task.assigneeHuman') },
          { value: 'agent', label: t('desktop.task.assigneeAgent') },
        ]}
        disabled={busy || task?.state === 'awaiting_confirmation'}
        onChange={(value) => change({ worker: value as Task['worker'] })}
      />
      {task && (
        <UiSelect
          label={t('desktop.task.status')}
          value={state}
          disabled={busy || task.state === 'awaiting_confirmation'}
          options={[
            ...(task.state === 'awaiting_confirmation'
              ? [{ value: 'awaiting_confirmation', label: t('desktop.task.confirmUsingPanel') }]
              : []),
            {
              value: task.state === 'in_progress' ? 'in_progress' : 'open',
              label: t(
                task.state === 'in_progress' ? 'desktop.task.inProgress' : 'desktop.task.todo',
              ),
            },
            { value: 'done', label: t('desktop.task.completed') },
            { value: 'closed', label: t('desktop.task.closed') },
          ]}
          onChange={(value) => change({ state: value as Task['state'] })}
        />
      )}
      <label>
        {t('desktop.task.dueOptional')}
        <span className="goal-task-time">
          <DateInput
            value={dueAt.date}
            disabled={busy}
            onValueChange={(date) => change({ dueAt: { ...dueAt, date } })}
          />
          <TimeInput
            value={dueAt.time}
            disabled={busy}
            onValueChange={(time) => change({ dueAt: { ...dueAt, time } })}
          />
        </span>
      </label>
      <label>
        {t('desktop.task.reminderOptional')}
        <span className="goal-task-time">
          <DateInput
            value={checkAt.date}
            disabled={busy}
            onValueChange={(date) => change({ checkAt: { ...checkAt, date } })}
          />
          <TimeInput
            value={checkAt.time}
            disabled={busy}
            onValueChange={(time) => change({ checkAt: { ...checkAt, time } })}
          />
        </span>
      </label>
      <TaskDependencies
        task={task}
        tasks={tasks}
        selected={dependsOn}
        disabled={busy}
        onChange={(dependsOn) => change({ dependsOn })}
      />
      <label>
        {t('desktop.task.description')}
        <TextArea
          variant="secondary"
          fullWidth
          rows={3}
          value={description}
          disabled={busy}
          onChange={(e) => change({ description: e.target.value })}
        />
      </label>
      {!task && (
        <div>
          <h4>{t('desktop.task.criteria')}</h4>
          {criteria.map((text, i) => (
            <div className="task-criteria-line" key={i}>
              <span>{String(i + 1).padStart(2, '0')}</span>
              <Input
                variant="secondary"
                fullWidth
                aria-label={t('desktop.task.criteria') + ' ' + (i + 1)}
                disabled={busy}
                value={text}
                onChange={(event) =>
                  setCriteria(
                    criteria.map((old, index) => (i === index ? event.target.value : old)),
                  )
                }
              />
              <IconButton
                label={t('desktop.task.removeCriterion') + ' ' + (i + 1)}
                icon="close"
                disabled={busy}
                onClick={() => setCriteria(criteria.filter((_, index) => index !== i))}
              />
            </div>
          ))}
          <button
            type="button"
            className="account-link"
            disabled={busy}
            onClick={() => setCriteria([...criteria, ''])}
          >
            + {t('desktop.task.addCriterion')}
          </button>
        </div>
      )}
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
      {deleting && <p className="goal-rule-error">{t('desktop.task.deletionEffect')}</p>}
      <div className="goal-rule-actions">
        {task && (
          <button
            type="button"
            className="pill goal-rule-delete"
            disabled={busy || !!error}
            onClick={() => (deleting ? void submit(true) : setDeleting(true))}
          >
            {deleting ? t('desktop.task.confirmDelete') : t('desktop.task.delete')}
          </button>
        )}
        <button type="button" className="pill" disabled={busy} onClick={onCancel}>
          {t('desktop.action.cancel')}
        </button>
        <button
          type="submit"
          className="pill primary"
          disabled={busy || !!error || !worker || !title.trim() || !description.trim()}
        >
          {busy ? (
            <LoadingLabel>{t('desktop.action.processing')}</LoadingLabel>
          ) : (
            t('desktop.action.save')
          )}
        </button>
      </div>
    </form>
  );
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
