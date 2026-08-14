import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import App from './App';
import type { Memory } from './api';

const renderApp = (initialPath = '/') => render(<MemoryRouter initialEntries={[initialPath]}><App /></MemoryRouter>);

const memory = (topic: string): Memory => ({
  id: topic, topic, topicKey: topic, content: `${topic} content`, summary: `${topic} memory`,
  memoryType: 'Fact', importance: 8, tags: [], people: [], status: 'active', confidence: 0.8,
  source: null, sourceConversation: null, createdAt: '', updatedAt: '', lastAccess: '', accessCount: 0, version: 1, decay: 0.01,
});
const response = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify({ success: status < 400, data }), { status, headers: { 'content-type': 'application/json' } }));

test('a stale topic response cannot overwrite the newly selected topic', async () => {
  let resolveFirst!: (value: Response) => void;
  const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([
      { topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null },
      { topicKey: 'beta', memoryCount: 1, updatedAt: null, lastMemoryAt: null },
    ]);
    if (url.includes('/alpha/memories')) return first;
    if (url.includes('/beta/memories')) return response({ memories: [memory('beta')], total: 1, limit: 50, offset: 0 });
    throw new Error(`Unexpected request: ${url}`);
  });
  renderApp();
  fireEvent.click(await screen.findByRole('button', { name: /beta 1/i }));
  expect(await screen.findByText('beta memory')).toBeVisible();
  resolveFirst(new Response(JSON.stringify({ success: true, data: { memories: [memory('alpha')], total: 1, limit: 50, offset: 0 } })));
  await waitFor(() => expect(screen.queryByText('alpha memory')).not.toBeInTheDocument());
  expect(screen.getByText('beta memory')).toBeVisible();
});

test('Escape closes a detail dialog', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => String(input) === '/api/topics'
    ? response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }])
    : response({ memories: [memory('alpha')], total: 1, limit: 50, offset: 0 }));
  renderApp();
  fireEvent.click(await screen.findByRole('button', { name: /alpha memory/i }));
  const dialog = screen.getByRole('dialog');
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('memory delete failures close the dialog and surface an accessible error', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (String(input) === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (init?.method === 'DELETE') return Promise.resolve(new Response(JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Delete failed' } }), { status: 500 }));
    return response({ memories: [memory('alpha')], total: 1, limit: 50, offset: 0 });
  });
  renderApp();
  fireEvent.click(await screen.findByRole('button', { name: /alpha memory/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Delete failed');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('shows a reindex button when list results include vector compatibility metadata', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (url.includes('/alpha/reindex')) return response({ topicKey: 'alpha', mode: 'stale', total: 1, reindexed: 1, limit: 100, offset: 0, activeEmbedding: { embeddingModel: 'test', embeddingVersion: 'v1' } });
    return response({
      memories: [memory('alpha')],
      total: 1,
      limit: 50,
      offset: 0,
      vectorCompatibility: { activeEmbedding: { embeddingModel: 'test', embeddingVersion: 'v1' }, compatibleCount: 0, incompatibleCount: 1, legacyCount: 1 },
      reindexHint: 'Run: cli-memory reindex --topic alpha --mode stale',
    });
  });
  renderApp();
  const button = await screen.findByRole('button', { name: 'Reindex stale vectors' });
  expect(screen.getByRole('status')).toHaveTextContent('Vector compatibility: 0 compatible, 1 incompatible, 1 legacy.');
  fireEvent.click(button);
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/topics/alpha/reindex', expect.objectContaining({ method: 'POST' })));
});

test('shows a migrate schema button when a topic read requires migration', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (url.includes('/alpha/migrate-schema')) return response({ topicKey: 'alpha', migrated: true, reason: 'rebuilt' });
    if (url.includes('/alpha/memories')) {
      return Promise.resolve(new Response(JSON.stringify({ success: false, error: { code: 'SCHEMA_MIGRATION_REQUIRED', message: "Topic 'alpha' requires schema migration. Run: cli-memory migrate-schema --topic alpha" } }), { status: 409, headers: { 'content-type': 'application/json' } }));
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  renderApp();
  const button = await screen.findByRole('button', { name: 'Migrate schema' });
  expect(screen.getByRole('alert')).toHaveTextContent('requires schema migration');
  fireEvent.click(button);
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/topics/alpha/migrate-schema', expect.objectContaining({ method: 'POST' })));
});
