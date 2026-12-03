import { createRoot } from 'react-dom/client';
import { client, runtimeConnection } from '../src/renderer/host/chat-client.js';
import { saveDesktopLanguage, useDesktopLanguage } from '../src/renderer/i18n/locale.js';
import { DesktopToastLayer } from '../src/renderer/ui/result-toast.js';
import { ItemsPage } from '../src/renderer/pages/goals/items-page.js';
import { itemTaskGroup, matchesTaskFilter } from '../src/renderer/pages/goals/task-status.js';
import { SkillsPanel } from '../src/renderer/pages/skills/skills.js';
import { HarnessSettingsPanel } from '../src/renderer/pages/harnesses/harness-settings.js';

const connected = { reconnecting: false, revision: 0 };
runtimeConnection.getSnapshot = () => connected;

const tasks = [
  ['open', 'human', '用户写的任务'],
  ['in_progress', 'human', 'In-flight task'],
  ['awaiting_confirmation', 'agent', 'Approval task'],
  ['open', 'agent', 'Agent task'],
  ['done', 'human', 'Completed task'],
  ['closed', 'agent', 'Closed task'],
].map(([state, worker, title], index) => ({
  taskId: String(index),
  state,
  worker,
  title,
  description: '用户写的描述',
  conversationId: 'fixture',
  goalId: null,
  blockedBy: [],
  dependsOn: [],
  doneWhen: [],
  revision: 1,
}));
const mode = new URLSearchParams(location.search).get('case');
const taskRows = mode === 'empty' ? [] : tasks;
const profile = (kind, availability) => ({ kind, profileId: kind, availability });
Object.assign(client, {
  skills: async () => ({
    items: [
      { name: 'hh-goal', source: 'builtin', description: '内置技能原始说明', enabled: true },
      { name: 'hh-goal', source: 'workspace', description: '用户自定义技能说明', enabled: true },
    ],
  }),
  allTasks: async (_cursor, _limit, filter, group) => ({
    items: taskRows.filter(
      (task) => matchesTaskFilter(task, filter) && itemTaskGroup(task.state) === group,
    ),
  }),
  taskCounts: async () => ({
    items: taskRows.map(({ worker, state }) => ({ worker, state, count: 1 })),
  }),
  profiles: async (kind) => {
    if (kind === 'opencode' && mode === 'error') throw Error('fixture');
    if (kind === 'openclaw') return [];
    return [profile(kind, kind === 'opencode' ? 'unavailable' : 'ready')];
  },
  harnessInstallations: async () => ({
    canManage: true,
    openclaw: false,
    opencode: true,
    pi: true,
    codex: true,
  }),
  codexInstallation: async () => ({
    cliAvailability: 'available',
    loginStatus: 'signedOut',
    currentVersion: '1.0.0',
    recommendedVersion: null,
    helperFailures: [],
  }),
  installHarness: async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    throw Error('harness_install_failed');
  },
});

const root = document.querySelector('#root');
const screen = new URLSearchParams(location.search).get('screen') ?? 'tasks';
function App() {
  const language = useDesktopLanguage();
  return (
    <main data-language={language}>
      <DesktopToastLayer />
      <button
        type="button"
        data-fixture-language
        onClick={() => void saveDesktopLanguage(language === 'en' ? 'zh-CN' : 'en')}
      >
        {language === 'en' ? '简体中文' : 'English'}
      </button>
      {screen === 'tasks' ? (
        <ItemsPage
          agentName="hi bot"
          goals={[]}
          scopeKey="fixture"
          onOpenGoal={() => {}}
          goalDetailOpen={false}
          goalDetailError=""
          onCompose={() => {}}
          active
        />
      ) : screen === 'skills' ? (
        <SkillsPanel />
      ) : (
        <HarnessSettingsPanel
          scope={{ tenantId: 'fixture', accountId: 'fixture', agentId: 'fixture' }}
          initiallyExpandCodex={false}
          onConfigureModel={() => {}}
          onModelsChanged={() => {}}
          modelSettingsRevision={0}
          selection={{ currentProfileId: 'pi' }}
          countSlot={null}
        />
      )}
    </main>
  );
}

createRoot(root).render(<App />);

const text = () => document.body.innerText;
const match = (value, expected) => {
  if (!expected.test(value)) throw Error(`Expected ${expected}; observed: ${value}`);
};
async function waitFor(find) {
  for (let tries = 0; tries < 150; tries++) {
    const value = find();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error('UI state did not appear: ' + text());
}
const item = (selector, value) =>
  Array.from(root.querySelectorAll(selector)).find((node) => node.textContent.includes(value));

async function verify() {
  await waitFor(() =>
    screen === 'tasks'
      ? item('button', mode === 'empty' ? '需我处理' : '用户写的任务')
      : screen === 'skills'
        ? text().includes('用户自定义技能说明')
        : item('button,span', '当前 Runtime'),
  );
  root.querySelector('[data-fixture-language]').click();
  await waitFor(() => root.querySelector('[data-language=en]'));
  // Assert first after the language change: the cached copy stays Chinese on the old implementation.
  if (screen === 'tasks') {
    match(
      text(),
      /Needs my attention[\s\S]*Assigned to me[\s\S]*Assigned to hi harness[\s\S]*All[\s\S]*To do/,
    );
    if (mode === 'empty') match(text(), /No tasks yet/);
    else {
      match(text(), /In progress/);
      match(text(), /Awaiting confirmation/);
      root.querySelector('[aria-label="用户写的任务"]').click();
      const details = await waitFor(() => root.querySelector('dialog'));
      match(details.innerText, /Status[\s\S]*To do[\s\S]*Assigned to me[\s\S]*用户写的描述/);
      details.dispatchEvent(new Event('cancel', { cancelable: true }));
      for (const filter of ['Assigned to me', 'Assigned to hi harness', 'All']) {
        item('.items-switch button', filter).click();
        await waitFor(() => {
          const titles = [...root.querySelectorAll('.task-state-open .item-title')].map(
            (title) => title.textContent,
          );
          if (filter === 'Assigned to me')
            return titles.includes('用户写的任务') && !titles.includes('Agent task');
          if (filter === 'Assigned to hi harness')
            return !titles.includes('用户写的任务') && titles.includes('Agent task');
          return titles.includes('用户写的任务') && titles.includes('Agent task');
        });
      }
      for (const group of ['done', 'closed'])
        root.querySelector(`.task-state-${group} summary`).click();
      await waitFor(() => text().includes('Completed task') && text().includes('Closed task'));
    }
  } else if (screen === 'skills') {
    match(text(), /用户自定义技能说明/);
    item('[role=tab]', 'Official').click();
    await waitFor(() => /Manage goals and tasks/.test(text()));
    if (text().includes('内置技能原始说明')) throw Error(text());
  } else {
    match(text(), /Current runtime/);
    match(text(), /Select a model/);
    match(text(), /Uses your configured Claude Code/);
    match(text(), /OpenClaw CLI/);
    match(text(), /OpenCode CLI/);
    if (/\p{Script=Han}/u.test(text().replace('简体中文', ''))) throw Error(text());
    const install = root.querySelector('button[aria-label="Connect OpenClaw"]');
    match(install.textContent, /Install/);
    install.click();
    await waitFor(() => /Downloading and installing/.test(text()));
    await waitFor(() => /Installation did not finish/.test(text()));
  }
  root.querySelector('[data-fixture-language]').click();
  await waitFor(() => root.querySelector('[data-language=zh-CN]'));
  match(
    text(),
    screen === 'tasks'
      ? /需我处理/
      : screen === 'skills'
        ? /管理目标与任务/
        : /hi harness 内置执行器/,
  );
  if (screen === 'runtime') await waitFor(() => /安装未完成，请重试/.test(text()));
}

if (new URLSearchParams(location.search).has('verify')) {
  verify().then(
    () => (document.body.dataset.verification = 'passed'),
    (error) => {
      document.body.dataset.verification = 'failed';
      document.querySelector('#result').textContent = error.message;
    },
  );
}
