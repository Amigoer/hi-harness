import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { chatInlineImagePath } from '@hi-harness/client-sdk';
import { MessageBubble } from '../dist/ui/components/chat.js';
import { runtime, runDetails, extractMedia } from '../dist/runtime.js';

test('assistant images stay in prose, apart from attachments and code examples', () => {
  const source = { conversationId: 'chat', messageId: 'reply:1' };
  const path = chatInlineImagePath(source.conversationId, source.messageId, 0);
  const other = chatInlineImagePath(source.conversationId, 'reply:2', 0);
  const image = '![Diagram](' + path + ')';
  const media = extractMedia({
    text: [
      'Before ' + image + ' after',
      '~~~md',
      image,
      '~~~',
      '`' + image + '`',
      '![Another](' + other + ')',
      '![Remote](https://example.org/file.png)',
      '![Loading](/Users/example/chart',
    ].join('\n'),
    attachments: [{ attachmentId: 'a', name: 'notes.pdf', kind: 'file' }],
  });
  assert.deepEqual(
    media.items.map((item) => item.name),
    ['notes.pdf'],
  );
  const requested = [];
  const inlineImages = {
    ...source,
    render: (path, alt) => {
      requested.push(path);
      return createElement('button', null, alt);
    },
  };
  const render = (role) =>
    renderToStaticMarkup(createElement(MessageBubble, { role, text: media.text, inlineImages }));
  const html = render('assistant');
  assert.match(html, /Before <button>Diagram<\/button> after/);
  assert.ok(html.includes(image));
  assert.ok(html.includes('Loading'));
  assert.doesNotMatch(html, /\/Users\/example|example\.org|reply%3A2/);
  assert.ok(render('user').includes(image));
  assert.deepEqual(requested, [path]);
});

test('inline images use the scoped binary transport and reject failed reads', async () => {
  const path = chatInlineImagePath('chat', 'reply', 0);
  const { signal } = new AbortController();
  const requests = [];
  const api = runtime(
    {
      forAgent: (agent) => ({
        request: () => assert.fail('Expected binary transport'),
        async raw(input, options) {
          requests.push({ agent, input, signal: options.signal });
          return {
            status: requests.length === 1 ? 200 : 404,
            headers: { 'content-type': 'image/png' },
            bodyBase64: 'iVBORw==',
          };
        },
      }),
    },
    'blue',
  );
  const image = await api.attachments.read(path, signal);
  assert.equal(image.type, 'image/png');
  assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [137, 80, 78, 71]);
  await assert.rejects(api.attachments.read('/Users/example/chart.png', signal));
  assert.deepEqual(requests, [
    { agent: 'blue', input: { method: 'GET', path, responseType: 'base64' }, signal },
  ]);
  await assert.rejects(api.attachments.read(path, signal));
});

test('reference gateway selects scoped chat actions, agent and approval decisions', async () => {
  const calls = [];
  const api = runtime(
    {
      forAgent(agent) {
        return {
          async request(path, method, body) {
            calls.push([path, body, agent, method]);
            if (path === '/v1/conversations')
              return {
                items: [
                  { conversationId: 's', purpose: 'history' },
                  { conversationId: 'a', purpose: 'main' },
                ],
              };
          },
        };
      },
    },
    'blue',
  );
  assert.equal((await api.conversations())[0].conversationId, 'a');
  await api.snapshot('a');
  await api.send('a', 'hello', '123');
  await api.interrupt('a');
  await api.permission('a', 'codex', 'ask');
  for (const decision of ['once', 'always', 'deny']) await api.approve('a', 'approval', decision);
  assert.ok(calls.every((c) => c[2] === 'blue'));
  const path = '/v1/chat/conversations/a';
  assert.deepEqual(
    calls.slice(1).map((c) => c.slice(0, 2)),
    [
      [path + '?limit=40&paged=1', undefined],
      [path + '/messages', { text: 'hello', clientMessageId: '123' }],
      [path + '/interrupt', {}],
      [path + '/runtime', { profileId: 'codex', permission: 'ask' }],
      ...['allow', 'allow-always', 'deny'].map((decision) => [
        path + '/approvals',
        { approvalId: 'approval', decision },
      ]),
    ],
  );
});
test('only current unresolved approvals and final tool state are projected', () => {
  const events = ['approval_required', 'approval_resolved', 'tool_started', 'tool_completed'].map(
    (type) => ({
      runId: 'r',
      event: { type, approvalRef: 'x', callId: 'tool', name: 'test', request: { id: 'x' } },
    }),
  );
  const chat = { runId: 'r', status: 'awaiting_approval', events };
  assert.deepEqual(runDetails(chat).approvals, []);
  assert.deepEqual(
    runDetails(chat).steps.map((s) => s.status),
    ['done'],
  );
  assert.deepEqual(runDetails({ ...chat, events: events.slice(0, 1) }).approvals, [{ id: 'x' }]);
  assert.deepEqual(
    runDetails({ ...chat, runId: 'other', events: events.slice(0, 1) }).approvals,
    [],
  );
});
