import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatMessage, ConversationArtifact } from '@hi-harness/contracts';
import {
  ArtifactPreviewPanel,
  ArtifactPreviewContent,
  artifactsByMessage,
} from './artifact-cards.js';

const artifact: ConversationArtifact = {
  id: 'artifact',
  runId: 'run-1',
  type: 'doc',
  subtype: 'md',
  title: '项目周报',
  summary: '已完成的结果',
  path: '/workspace/report.md',
  createdAt: '2026-11-11T00:00:00Z',
};

test('speak replies carry their Run in source and keep artifacts below the final reply', () => {
  const query: ChatMessage = {
    id: 'query',
    role: 'user',
    text: 'Write a story',
    runId: artifact.runId!,
    createdAt: artifact.createdAt,
  };
  const reply: ChatMessage = {
    id: 'reply',
    role: 'assistant',
    text: 'Story ready',
    createdAt: artifact.createdAt,
    source: { kind: 'speak', conversationId: 'chat', runId: artifact.runId! },
  };
  const messages = [
    query,
    reply,
    { ...query, id: 'steer' },
    { ...reply, id: 'final' },
    { ...query, id: 'next-query', runId: 'next-run' },
  ];
  assert.deepEqual([...artifactsByMessage(messages, [artifact]).keys()], ['final']);
  // A report from another conversation must not borrow the source Run's artifacts.
  assert.equal(
    artifactsByMessage([{ ...reply, source: { ...reply.source!, kind: 'goal' } }], [artifact]).size,
    0,
  );
});

test('HTML previews isolate the document from the desktop host', () => {
  const html = renderToStaticMarkup(
    <ArtifactPreviewContent preview={{ kind: 'html', content: '<h1>Report</h1>' }} title="产物" />,
  );
  assert.match(html, /sandbox=""/);
  assert.match(html, /Content-Security-Policy/);
  assert.doesNotMatch(html, /allow-scripts|allow-same-origin/);
});

test('message web previews isolate the page and keep an original link', () => {
  const html = renderToStaticMarkup(
    <ArtifactPreviewPanel
      conversationId="chat"
      scopeFiles={false}
      artifact={{ webUrl: 'https://example.com/', title: 'Example' }}
    />,
  );
  assert.match(html, /<iframe[^>]*sandbox=""/);
  assert.match(html, /referrerPolicy="no-referrer"/i);
  assert.match(html, /href="https:\/\/example.com\/"/);
  assert.doesNotMatch(html, /allow-scripts|allow-same-origin/);
});

test('the original file action keeps a sidechat scoped to its conversation', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    window,
    document,
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
    },
  });
  const calls: unknown[] = [];
  window.webkit = {
    messageHandlers: {
      hh: {
        async postMessage(input: unknown) {
          calls.push(input);
          return { kind: 'text', content: 'Report' };
        },
      },
    },
  };
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  await import('../../../host/chat-client.js');
  await import('../../../host/native-channels.js');
  const path = '/project/report.md';
  await act(async () => {
    root.render(
      <ArtifactPreviewPanel
        conversationId="sidechat"
        scopeFiles
        artifact={{ messageId: 'native:1', offset: 0, path, title: 'report.md' }}
      />,
    );
  });
  await act(async () => {
    document.querySelector<HTMLButtonElement>('button.markdown-file-link')!.click();
  });
  assert.deepEqual(calls.at(-1), {
    method: 'revealAuthorizedFile',
    identity: null,
    conversationId: 'sidechat',
    path,
  });
});
