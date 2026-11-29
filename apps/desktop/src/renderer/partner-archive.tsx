import { useEffect, useId, useRef, useState } from 'react';
import type { AgentView } from '@hh/contracts';
import { userMemoryTemplate } from '@hh/prompts/user-memory';
import { archiveDocumentContent } from './archive-document-content.js';
import { client } from './chat-client.js';
import { Icon, IconButton } from './components.js';
import { desktopAgentName, t } from './locale.js';
import { MemoryLibraryDialog } from './memory-page.js';
import { MessageMarkdown } from './message-markdown.js';
import { useCompanionAppearance } from './pet-avatar.js';
import { PetPreview } from './pet-preview.js';
import { petText } from './pet-text.js';
import './partner-archive.css';

type MemoryFile = 'agent' | 'user';
type Detail = 'name' | 'appearance';

export function PartnerArchive({
  agent,
  onRename,
  onDiscuss,
  onClose,
  onManageAppearance,
  initiallyManage,
}: {
  agent: AgentView;
  onRename(agent: AgentView): void;
  onDiscuss(text: string): void;
  onClose(): void;
  onManageAppearance(): void;
  initiallyManage: boolean;
}) {
  const agentName = desktopAgentName(agent);
  const [detail, setDetail] = useState<Detail>();
  const [expanded, setExpanded] = useState<MemoryFile>();
  const [library, setLibrary] = useState<'all' | 'preferences' | undefined>(
    initiallyManage ? 'all' : undefined,
  );
  const memoryButton = useRef<HTMLButtonElement>(null);
  const appearanceButton = useRef<HTMLButtonElement>(null);
  const nameButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (detail) backButton.current?.focus();
  }, [detail]);

  function back() {
    const trigger = detail === 'name' ? nameButton : appearanceButton;
    setDetail(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  const title = t(
    detail === 'name' ? 'desktop.chat.editPartnerName' : 'desktop.chat.partnerAppearance',
  );

  return (
    <div className="partner-archive">
      <div hidden={detail !== undefined}>
        <button
          type="button"
          className="archive-memory-card"
          aria-label={t('desktop.memory.title')}
          aria-haspopup="dialog"
          ref={memoryButton}
          onClick={() => setLibrary('all')}
        >
          <span className="archive-memory-icon">
            <Icon name="memory" />
          </span>
          <span className="archive-memory-label">
            <strong>{t('desktop.memory.title')}</strong>
            <span>{t('desktop.chat.archiveMemoryHint')}</span>
          </span>
          <span className="archive-card-chevron">
            <Icon name="chevron" />
          </span>
        </button>
        <div className="archive-settings">
          <button
            ref={nameButton}
            type="button"
            className="archive-row"
            onClick={() => setDetail('name')}
          >
            <span>{t('desktop.chat.partnerName')}</span>
            <span className="archive-value">{agentName}</span>
            <Icon name="chevron" />
          </button>
          <button
            ref={appearanceButton}
            type="button"
            className="archive-row"
            onClick={() => setDetail('appearance')}
          >
            <span>{t('desktop.chat.partnerAppearance')}</span>
            <Icon name="chevron" />
          </button>
        </div>
        <ArchiveDocument
          file="agent"
          title={t('settings.memory.agentTitle', { agent: agentName })}
          expanded={expanded === 'agent'}
          onToggle={() => setExpanded(expanded === 'agent' ? undefined : 'agent')}
          onDiscuss={onDiscuss}
        />
        <ArchiveDocument
          file="user"
          title={t('settings.memory.userTitle', { agent: agentName })}
          expanded={expanded === 'user'}
          onToggle={() => setExpanded(expanded === 'user' ? undefined : 'user')}
          onDiscuss={onDiscuss}
          refresh={Boolean(library)}
          onCorrect={() => setLibrary('preferences')}
        />
      </div>
      {detail && (
        <section className="archive-detail" aria-label={title}>
          <header className="archive-detail-nav">
            <button
              type="button"
              className="icon-button"
              ref={backButton}
              aria-label={t('settings.detail.back')}
              onClick={back}
            >
              <Icon name="back" />
            </button>
            <h2>{title}</h2>
            <IconButton label={t('desktop.chat.close')} icon="close" onClick={onClose} />
          </header>
          {detail === 'name' && (
            <ArchiveName agent={agent} agentName={agentName} onRename={onRename} onDone={back} />
          )}
          {detail === 'appearance' && <ArchiveAppearance onManage={onManageAppearance} />}
        </section>
      )}
      {library && (
        <MemoryLibraryDialog
          agentName={agentName}
          initiallyPreferences={library === 'preferences'}
          trigger={memoryButton.current}
          onClose={() => {
            setLibrary(undefined);
            requestAnimationFrame(() => memoryButton.current?.focus({ preventScroll: true }));
          }}
        />
      )}
    </div>
  );
}

function ArchiveName({
  agent,
  agentName,
  onRename,
  onDone,
}: {
  agent: AgentView;
  agentName: string;
  onRename(agent: AgentView): void;
  onDone(): void;
}) {
  const [name, setName] = useState(agentName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const errorId = useId();
  const canSave = !busy && name.trim() !== '' && name.trim() !== agentName;
  return (
    <form
      ref={form}
      className="archive-name"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canSave) return;
        setBusy(true);
        setError(false);
        try {
          onRename(await client.renameAgent(agent.agentId, name.trim()));
          if (form.current) onDone();
        } catch {
          setError(true);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        {t('desktop.chat.partnerName')}
        <input
          type="text"
          maxLength={120}
          required
          value={name}
          readOnly={busy}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setName(event.target.value);
            setError(false);
          }}
        />
      </label>
      <div className="archive-edit-actions">
        <button type="submit" className="pill primary" disabled={!canSave}>
          {t('settings.accounts.saveName')}
        </button>
      </div>
      {error && (
        <p role="alert" id={errorId}>
          {t('settings.accounts.couldNotSaveTheName')}
        </p>
      )}
    </form>
  );
}

function ArchiveAppearance({ onManage }: { onManage(): void }) {
  const appearance = useCompanionAppearance();
  const [failedSource, setFailedSource] = useState('');
  return appearance ? (
    <div className="archive-appearance">
      <div className="archive-heading">
        <h3>{petText(appearance.item).name}</h3>
        <span>{t('settings.pets.currentlyInUse')}</span>
      </div>
      <PetPreview
        key={appearance.source}
        item={appearance.item}
        source={appearance.source}
        onError={() => setFailedSource(appearance.source)}
      />
      {failedSource === appearance.source && (
        <p role="alert">{t('settings.pets.couldNotLoadThePreview')}</p>
      )}
      <button type="button" className="pill" onClick={onManage}>
        {t('settings.pets.petSettings')}
      </button>
    </div>
  ) : (
    <p role="status">{t('settings.pets.loadingInstalledPets')}</p>
  );
}

function ArchiveDocument({
  file,
  title,
  expanded,
  onToggle,
  onDiscuss,
  refresh,
  onCorrect,
}: {
  file: MemoryFile;
  title: string;
  expanded: boolean;
  onToggle(): void;
  onDiscuss(text: string): void;
  refresh?: boolean;
  onCorrect?: () => void;
}) {
  const [doc, setDoc] = useState<Awaited<ReturnType<typeof client.memory>>>();
  const [unavailable, setUnavailable] = useState(false);
  const id = useId();
  const sectionToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (refresh) return;
    let active = true;
    void client.memory(file).then(
      (value) => {
        if (!active) return;
        setDoc(value);
        setUnavailable(false);
      },
      () => {
        if (active) setUnavailable(true);
      },
    );
    return () => {
      active = false;
    };
  }, [file, refresh]);

  const text = doc?.text ?? '';
  const { readable, summary, manual, managed } = archiveDocumentContent(
    file,
    text,
    userMemoryTemplate,
  );
  const status = t(
    unavailable
      ? 'settings.memory.unavailable'
      : doc
        ? 'settings.memory.empty'
        : 'settings.memory.loading',
  );

  return (
    <section className="archive-document">
      <button
        type="button"
        className="archive-row archive-document-toggle"
        ref={sectionToggle}
        aria-expanded={expanded}
        aria-controls={id}
        onClick={onToggle}
      >
        <span className="archive-document-label">
          <strong>{title}</strong>
          {!expanded && <span className="archive-summary">{summary || status}</span>}
        </span>
        <Icon name="chevron" />
      </button>
      <div id={id} hidden={!expanded}>
        {expanded &&
          (doc ? (
            <ArchiveDocumentBody
              file={file}
              title={title}
              text={text}
              readable={readable}
              manual={manual}
              managed={managed}
              onCorrect={onCorrect}
              configuredSoul={doc.configuredSoul}
              onDocumentChange={(updated) => setDoc((previous) => ({ ...previous, ...updated }))}
              onFinishEdit={() => {
                sectionToggle.current?.focus({ preventScroll: true });
                sectionToggle.current?.scrollIntoView({ block: 'nearest' });
              }}
              onDiscuss={() =>
                onDiscuss(
                  t('desktop.chat.archiveDiscussionDraft', {
                    file: file === 'agent' ? 'AGENT.md' : 'USER.md',
                  }),
                )
              }
            />
          ) : (
            <p role={unavailable ? 'alert' : 'status'}>{status}</p>
          ))}
      </div>
    </section>
  );
}

function ArchiveDocumentBody({
  file,
  title,
  text,
  readable,
  configuredSoul,
  manual,
  managed,
  onCorrect,
  onDocumentChange,
  onFinishEdit,
  onDiscuss,
}: {
  file: MemoryFile;
  title: string;
  text: string;
  readable: string;
  configuredSoul?: string | undefined;
  manual: string;
  managed?: string | undefined;
  onCorrect?: (() => void) | undefined;
  onDocumentChange(doc: Awaited<ReturnType<typeof client.memory>>): void;
  onFinishEdit(): void;
  onDiscuss(): void;
}) {
  const [draft, setDraft] = useState<{
    text: string;
    base: string;
    original: string;
    managed?: string | undefined;
    latestManual?: string | undefined;
  }>();
  const [error, setError] = useState<
    'settings.memory.saveFailed' | 'settings.memory.saveConflict' | 'settings.memory.reloadFailed'
  >();
  const [busy, setBusy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const editing = draft !== undefined;
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);

  function finish() {
    setError(undefined);
    setDraft(undefined);
    requestAnimationFrame(onFinishEdit);
  }

  if (!draft) {
    return (
      <div className="archive-document-body">
        {readable ? <MessageMarkdown text={readable} /> : <p>{t('settings.memory.empty')}</p>}
        {configuredSoul && (
          <details className="archive-soul">
            <summary>{t('desktop.chat.configuredSoul')}</summary>
            <MessageMarkdown text={configuredSoul} />
          </details>
        )}
        <div className="archive-document-actions">
          <button
            type="button"
            onClick={() => setDraft({ text: manual, base: text, original: manual, managed })}
          >
            {t('settings.memory.edit')}
          </button>
          <button type="button" onClick={onDiscuss}>
            {t('desktop.chat.discussArchiveSection')}
          </button>
        </div>
      </div>
    );
  }
  const needsReload = error !== undefined && error !== 'settings.memory.saveFailed';
  const dirty = draft.text !== draft.original;
  const canSave = !busy && !needsReload && dirty;
  const showLatest = draft.latestManual !== undefined;

  const reloadLatest = async () => {
    setBusy(true);
    try {
      const latest = await client.memory(file);
      const updated = archiveDocumentContent(file, latest.text, userMemoryTemplate);
      setDraft({
        text: draft.text,
        base: latest.text,
        original: updated.manual,
        managed: updated.managed,
        latestManual: updated.manual !== draft.original || showLatest ? updated.manual : undefined,
      });
      onDocumentChange(latest);
      setError(undefined);
      editor.current?.focus({ preventScroll: true });
    } catch {
      setError('settings.memory.reloadFailed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="archive-document-body"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canSave) return;
        setError(undefined);
        setBusy(true);
        try {
          const updated = await client.saveMemory(
            file,
            draft.managed
              ? [draft.text.trimEnd(), draft.managed].filter(Boolean).join('\n\n') + '\n'
              : draft.text,
            draft.base,
          );
          onDocumentChange(updated);
          finish();
        } catch (cause) {
          setError(
            cause instanceof Error && cause.message === 'conflict'
              ? 'settings.memory.saveConflict'
              : 'settings.memory.saveFailed',
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="archive-manual-label">
        {file === 'user' && t('desktop.chat.editManualProfile')}
        <textarea
          aria-label={title}
          aria-describedby={error ? errorId : undefined}
          ref={editor}
          maxLength={8000}
          readOnly={busy}
          value={draft.text}
          onChange={(event) => {
            setDraft({ ...draft, text: event.target.value });
            if (error === 'settings.memory.saveFailed') setError(undefined);
          }}
        />
      </label>
      {showLatest && (
        <details open className="archive-soul">
          <summary>{t('settings.memory.latestManual')}</summary>
          {draft.latestManual ? (
            <MessageMarkdown text={draft.latestManual} />
          ) : (
            <p>{t('settings.memory.empty')}</p>
          )}
        </details>
      )}
      <div className="archive-edit-actions">
        {onCorrect && (
          <button
            type="button"
            className="archive-correction"
            disabled={busy || dirty}
            onClick={() => {
              setDraft(undefined);
              setError(undefined);
              onCorrect();
            }}
          >
            {t('desktop.chat.correctMemory')}
          </button>
        )}
        <button type="button" className="pill" disabled={busy} onClick={finish}>
          {t('settings.memory.cancel')}
        </button>
        <button type="submit" className="pill primary" disabled={!canSave}>
          {t(showLatest && dirty ? 'settings.memory.saveDraft' : 'settings.memory.save')}
        </button>
      </div>
      {error && (
        <p role="alert" id={errorId}>
          {t(error)}
        </p>
      )}
      {needsReload && (
        <button type="button" className="pill" disabled={busy} onClick={reloadLatest}>
          {t('settings.memory.reloadLatest')}
        </button>
      )}
    </form>
  );
}
