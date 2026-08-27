import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import App from './App';
import type { Memory } from './api';

const renderApp = (initialPath = '/') => render(<MemoryRouter initialEntries={[initialPath]}><App /></MemoryRouter>);

const memory = (topic: string): Memory => ({
  id: topic, topic, topicKey: topic, content: `${topic} content`, summary: `${topic} memory`,
  memoryType: 'Fact', importance: 8, tier: 'long-term', tags: [], people: [], status: 'active', supersedes: [], supersededBy: [], confidence: 0.8,
  source: null, sourceConversation: null, validFrom: '', validTo: null, createdAt: '', updatedAt: '', lastAccess: '', accessCount: 0, version: 1, decay: 0.01,
});
const response = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify({ success: status < 400, data }), { status, headers: { 'content-type': 'application/json' } }));
const embedding = { backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', embeddingVersion: 'v1', dimension: 768 } as const;
const embeddingStatus = { state: 'ready', backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', phase: 'ready', message: 'Embedding runtime ready.', updatedAt: '2026-01-01T00:00:00.000Z', progress: 1 } as const;

test('a stale topic response cannot overwrite the newly selected topic', async () => {
  let resolveFirst!: (value: Response) => void;
  const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([
      { topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null },
      { topicKey: 'beta', memoryCount: 1, updatedAt: null, lastMemoryAt: null },
    ]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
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
    : String(input) === '/api/embedding'
      ? response(embedding)
      : String(input) === '/api/embedding/status'
        ? response(embeddingStatus)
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
    if (String(input) === '/api/embedding') return response(embedding);
    if (String(input) === '/api/embedding/status') return response(embeddingStatus);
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
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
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
  expect(screen.getByText('onnx-community/embeddinggemma-300m-ONNX')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('Vector compatibility: 0 compatible, 1 incompatible, 1 legacy.');
  fireEvent.click(button);
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/topics/alpha/reindex', expect.objectContaining({ method: 'POST' }))); 
});

test('tier filter is forwarded to list and search requests', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url.includes('/alpha/search')) {
      expect(init?.method).toBe('POST');
      expect(init?.body).toBe(JSON.stringify({ query: 'alpha', limit: 20, tiers: ['working'] }));
      return response({ memories: [memory('alpha')], total: 1 });
    }
    if (url.includes('/alpha/memories')) {
      expect(url).toContain('tiers=working');
      return response({ memories: [memory('alpha')], total: 1, limit: 50, offset: 0 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  renderApp();
  fireEvent.change(await screen.findByLabelText('Filter by tier'), { target: { value: 'working' } });
  fireEvent.change(screen.getByLabelText('Search this topic'), { target: { value: 'alpha' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Search' }).closest('form')!);
  await screen.findByText('alpha memory');
});

test('changing tier preserves the current query and reruns search', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url.includes('/alpha/search')) {
      const body = JSON.parse(String(init?.body));
      expect(body.query).toBe('alpha');
      return response({ memories: [memory('alpha')], total: 1 });
    }
    if (url.includes('/alpha/memories')) {
      return response({ memories: [memory('alpha')], total: 1, limit: 50, offset: 0 });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  renderApp();
  const searchInput = await screen.findByLabelText('Search this topic');
  fireEvent.change(searchInput, { target: { value: 'alpha' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Search' }).closest('form')!);
  await screen.findByText('alpha memory');

  fireEvent.change(screen.getByLabelText('Filter by tier'), { target: { value: 'working' } });

  expect(screen.getByLabelText('Search this topic')).toHaveValue('alpha');
  await screen.findByText('alpha memory');
});

test('reindex button keeps batching until stale vectors are exhausted', async () => {
  let reindexCalls = 0;
  let memoryListCalls = 0;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 150, updatedAt: null, lastMemoryAt: null }]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url.includes('/alpha/reindex')) {
      reindexCalls += 1;
      return response({
        topicKey: 'alpha',
        mode: 'stale',
        total: reindexCalls === 1 ? 150 : 50,
        reindexed: reindexCalls === 1 ? 100 : 50,
        limit: 100,
        offset: 0,
        activeEmbedding: { embeddingModel: 'test', embeddingVersion: 'v1' },
      });
    }
    if (url.includes('/alpha/memories')) {
      memoryListCalls += 1;
      return response(memoryListCalls === 1
        ? {
            memories: [memory('alpha')],
            total: 1,
            limit: 50,
            offset: 0,
            vectorCompatibility: { activeEmbedding: { embeddingModel: 'test', embeddingVersion: 'v1' }, compatibleCount: 0, incompatibleCount: 150, legacyCount: 0 },
            reindexHint: 'Run: cli-memory reindex --topic alpha --mode stale',
          }
        : {
            memories: [memory('alpha')],
            total: 1,
            limit: 50,
            offset: 0,
          });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  renderApp();
  fireEvent.click(await screen.findByRole('button', { name: 'Reindex stale vectors' }));
  await waitFor(() => expect(reindexCalls).toBe(2));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Reindex stale vectors' })).toBeNull());
});

test('shows a migrate schema button when a topic read requires migration', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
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

test('shows embedding loading progress while runtime is still initializing', async () => {
  let resolveEmbedding!: (value: Response) => void;
  const embeddingPromise = new Promise<Response>((resolve) => { resolveEmbedding = resolve; });
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([{ topicKey: 'alpha', memoryCount: 1, updatedAt: null, lastMemoryAt: null }]);
    if (url === '/api/embedding') return embeddingPromise as Promise<Response>;
    if (url === '/api/embedding/status') return response({ state: 'loading', backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', phase: 'downloading', message: 'Loading model.onnx for onnx-community/embeddinggemma-300m-ONNX.', updatedAt: '2026-01-01T00:00:00.000Z', progress: 0.42, file: 'onnx/model.onnx' });
    return response({ memories: [memory('alpha')], total: 1, limit: 50, offset: 0 });
  });
  renderApp();
  expect(await screen.findByText(/Loading model\.onnx/i)).toBeVisible();
  expect(screen.getByText(/42%/)).toBeVisible();
  resolveEmbedding(new Response(JSON.stringify({ success: true, data: embedding }), { status: 200, headers: { 'content-type': 'application/json' } }));
});
