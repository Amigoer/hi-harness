import { t } from '../../i18n/locale.js';
import { useRef, useState } from 'react';
import { TextArea } from '@heroui/react/textarea';
import { Icon } from '../../ui/components.js';
import { UserQuestionCard, type UserAnswer, type UserQuestion } from './user-question.js';
import './user-question-preview.css';

const sessions = [
  {
    id: 'project',
    get title() {
      return t('desktop.questionPreview.projectProgress');
    },
    get message() {
      return t('desktop.questionPreview.followProject');
    },
    get reply() {
      return t('desktop.questionPreview.projectResponse');
    },
    question: {
      get question() {
        return t('desktop.questionPreview.frequencyQuestion');
      },
      options: [
        {
          get label() {
            return t('desktop.questionPreview.importantChanges');
          },
          get description() {
            return t('desktop.questionPreview.importantChangesHint');
          },
          recommended: true,
        },
        {
          get label() {
            return t('desktop.questionPreview.daily');
          },
          get description() {
            return t('desktop.questionPreview.dailyHint');
          },
        },
        {
          get label() {
            return t('desktop.questionPreview.weekly');
          },
          get description() {
            return t('desktop.questionPreview.weeklyHint');
          },
        },
      ],
    },
  },
  {
    id: 'reading',
    get title() {
      return t('desktop.questionPreview.reading');
    },
    get message() {
      return t('desktop.questionPreview.readingRequest');
    },
    get reply() {
      return t('desktop.questionPreview.readingResponse');
    },
    question: {
      get question() {
        return t('desktop.questionPreview.readingQuestion');
      },
      options: [
        {
          get label() {
            return t('desktop.questionPreview.product');
          },
          get description() {
            return t('desktop.questionPreview.productHint');
          },
        },
        {
          get label() {
            return t('desktop.questionPreview.engineering');
          },
          get description() {
            return t('desktop.questionPreview.engineeringHint');
          },
        },
        {
          get label() {
            return t('desktop.questionPreview.both');
          },
          get description() {
            return t('desktop.questionPreview.bothHint');
          },
        },
      ],
    },
  },
] satisfies { id: string; title: string; message: string; reply: string; question: UserQuestion }[];

/** Each mounted conversation owns its question and drafts. All data stays in this local preview. */
function PreviewConversation({
  session,
  active,
}: {
  session: (typeof sessions)[number];
  active: boolean;
}) {
  const [open, setOpen] = useState(true);
  const [answer, setAnswer] = useState<UserAnswer>();
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<({ kind: 'chat'; text: string } | UserAnswer)[]>([]);
  const composer = useRef<HTMLTextAreaElement>(null);
  return (
    <section
      className="question-preview-session"
      hidden={!active}
      aria-label={t('desktop.questionPreview.conversation', { topic: String(session.title) })}
    >
      <div className="question-preview-history">
        <div className="question-preview-user">{session.message}</div>
        <p>{session.reply}</p>
        {messages.map((item, index) =>
          item.kind === 'chat' ? (
            <div className="question-preview-user" key={index}>
              {item.text}
            </div>
          ) : (
            <div className="question-preview-result" role="status" key={index}>
              <span>
                {item.kind === 'skip'
                  ? t('desktop.questionPreview.skipped')
                  : t('desktop.questionPreview.answer', { answer: String(item.text) })}
              </span>
              <small>{t('desktop.questionPreview.localOnly')}</small>
            </div>
          ),
        )}
        {answer && (
          <button
            onClick={() => {
              setAnswer(undefined);
              setOpen(true);
            }}
          >
            {t('desktop.questionPreview.retry')}
          </button>
        )}
      </div>
      <div className="question-preview-dock">
        {!answer && (
          <UserQuestionCard
            open={open}
            question={session.question}
            onDismiss={() => {
              setOpen(false);
              composer.current?.focus();
            }}
            onAnswer={(value) => {
              setAnswer(value);
              setMessages((items) => [...items, value]);
              setOpen(false);
              composer.current?.focus();
            }}
          />
        )}
        {!answer && !open && (
          <button className="question-preview-reopen" onClick={() => setOpen(true)}>
            <Icon name="chat" />
            {t('desktop.questionPreview.openQuestion')}
            <Icon name="chevron" />
          </button>
        )}
        <form
          className="question-preview-composer"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.trim()) return;
            setMessages((items) => [...items, { kind: 'chat', text: draft.trim() }]);
            setDraft('');
          }}
        >
          <TextArea
            variant="secondary"
            ref={composer}
            aria-label={t('desktop.questionPreview.composer')}
            placeholder={t('desktop.questionPreview.composer')}
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button
            type="submit"
            aria-label={t('desktop.questionPreview.send')}
            disabled={!draft.trim()}
          >
            <Icon name="arrow" />
          </button>
        </form>
        <p className="question-preview-note">{t('desktop.questionPreview.title')}</p>
      </div>
    </section>
  );
}

export function UserQuestionPreview() {
  const [active, setActive] = useState('project');
  return (
    <main className="question-preview">
      <header>
        <span className="question-preview-brand">hi harness</span>
        <nav aria-label={t('desktop.questionPreview.switchChat')}>
          {sessions.map((session) => (
            <button
              key={session.id}
              aria-pressed={active === session.id}
              onClick={() => setActive(session.id)}
            >
              {session.title}
            </button>
          ))}
        </nav>
      </header>
      {sessions.map((session) => (
        <PreviewConversation key={session.id} session={session} active={active === session.id} />
      ))}
    </main>
  );
}
