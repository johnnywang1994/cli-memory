import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import App from '../App';

const response = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify({ success: status < 400, data }), { status, headers: { 'content-type': 'application/json' } }));
const embedding = { backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', embeddingVersion: 'v1', dimension: 768 } as const;
const embeddingStatus = { state: 'ready', backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', phase: 'ready', message: 'Embedding runtime ready.', updatedAt: '2026-01-01T00:00:00.000Z', progress: 1 } as const;

const collection = { topicKey: 'docs', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z' };

const renderDocs = () => render(<MemoryRouter initialEntries={['/docs']}><App /></MemoryRouter>);

test('docs page lists collections', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 2, sources: [{ source: '/notes.md', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z', chunkIndexes: [0, 1], chunks: [], text: 'first chunk\n\nsecond chunk' }] });
    return response([]);
  });
  renderDocs();
  expect(await screen.findByText('Docs Console')).toBeVisible();
  expect(await screen.findByText('onnx-community/embeddinggemma-300m-ONNX')).toBeVisible();
  expect(await screen.findByRole('button', { name: /docs 2/i })).toBeVisible();
  expect(await screen.findByText('/notes.md')).toBeVisible();
  expect(screen.queryByText(`first chunk

second chunk`)).toBeNull();
});

test('clicking the active collection reloads instead of clearing the current sources', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 2, sources: [{ source: '/notes.md', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z', chunkIndexes: [0, 1], chunks: [], text: 'first chunk\n\nsecond chunk' }] });
    return response([]);
  });
  renderDocs();
  const activeCollection = await screen.findByRole('button', { name: /docs 2/i });
  expect(await screen.findByText('/notes.md')).toBeVisible();
  fireEvent.click(activeCollection);
  expect(await screen.findByText('/notes.md')).toBeVisible();
  expect(screen.getByText('2 chunks in docs')).toBeVisible();
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/docs/docs/browse', expect.objectContaining({ signal: expect.any(AbortSignal) })));
});

test('docs search renders chunk results', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 0, sources: [] });
    if (url === '/api/docs/docs/search') return response({
      topicKey: 'docs', query: 'cache', total: 1, sourceTotal: 1, siblings: 1, full: false,
      chunks: [{ id: 'c1', topicKey: 'docs', source: '/notes.md', chunkIndex: 0, text: 'How to invalidate the cache', metadata: {}, distance: 0.5, hybridScore: 0.02, vectorRank: 1, ftsRank: 1 }],
      sources: [{ source: '/notes.md', matchedChunkIndexes: [0], includedChunkIndexes: [0, 1], totalChunks: 2, chunks: [{ id: 'c1', topicKey: 'docs', source: '/notes.md', chunkIndex: 0, text: 'How to invalidate the cache', metadata: {}, distance: 0.5, hybridScore: 0.02, vectorRank: 1, ftsRank: 1 }, { id: 'c2', topicKey: 'docs', source: '/notes.md', chunkIndex: 1, text: 'Then clear the worker cache', metadata: {}, distance: 0.6, hybridScore: 0.01, vectorRank: 2, ftsRank: 2 }], text: 'How to invalidate the cache\n\nThen clear the worker cache' }],
    });
    return response([]);
  });
  renderDocs();
  const input = await screen.findByPlaceholderText(/Search docs chunks/);
  fireEvent.change(input, { target: { value: 'cache' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  const result = await screen.findByRole('button', { name: /notes\.md/i });
  expect(await screen.findByText(/matched #0 · showing #0, #1/i)).toBeVisible();
  expect(screen.queryByText(`How to invalidate the cache

Then clear the worker cache`)).toBeNull();
  fireEvent.click(result);
  const dialog = await screen.findByRole('dialog', { name: 'Document detail' });
  expect(dialog).toBeVisible();
  expect(dialog).toHaveTextContent('How to invalidate the cache');
  expect(dialog).toHaveTextContent('Then clear the worker cache');
});

test('docs page opens grouped source content in a drawer from the default browse view', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 2, sources: [{ source: '/notes.md', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z', chunkIndexes: [0, 1], chunks: [], text: 'first chunk\n\nsecond chunk\n\nthird chunk' }] });
    return response([]);
  });
  renderDocs();
  fireEvent.click(await screen.findByRole('button', { name: /notes\.md/i }));
  const dialog = await screen.findByRole('dialog', { name: 'Document detail' });
  expect(dialog).toBeVisible();
  expect(dialog).toHaveTextContent('first chunk');
  expect(dialog).toHaveTextContent('second chunk');
  expect(dialog).toHaveTextContent('third chunk');
});

test('docs index posts paths and reports indexed chunks', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 0, sources: [] });
    if (url === '/api/docs/docs/index') return response({ topicKey: 'docs', inputs: ['/notes.md'], filesScanned: 1, chunksStored: 2, unchanged: 0, skipped: [] });
    return response([]);
  });
  renderDocs();
  const textarea = await screen.findByLabelText(/Index files, directories, or http/);
  fireEvent.change(textarea, { target: { value: '/notes.md' } });
  fireEvent.click(screen.getByRole('button', { name: 'Index' }));
  expect(await screen.findByText(/Indexed 1 files → 2 chunks/)).toBeVisible();
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/docs/docs/index', expect.objectContaining({ method: 'POST' })));
});

test('docs page can create the first collection from the empty state', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([]);
    if (url === '/api/docs/guides/browse') return response({ topicKey: 'guides', total: 0, sources: [] });
    return response([]);
  });
  vi.spyOn(window, 'prompt').mockReturnValue('guides');
  renderDocs();
  fireEvent.click(await screen.findByRole('button', { name: 'Create' }));
  expect(await screen.findByRole('heading', { name: 'guides' })).toBeVisible();
  expect(await screen.findByLabelText(/Index files, directories, or http\/https URLs/)).toBeVisible();
});

test('docs page can reindex an existing collection', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 1, sources: [{ source: '/notes.md', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z', chunkIndexes: [0, 1], chunks: [], text: 'first chunk\n\nsecond chunk' }], vectorCompatibility: { activeEmbedding: { embeddingModel: 'test', embeddingVersion: 'v2' }, compatibleCount: 0, incompatibleCount: 1, legacyCount: 0 } });
    if (url === '/api/docs/docs/index') return response({ topicKey: 'docs', inputs: ['/notes.md'], filesScanned: 1, chunksStored: 2, unchanged: 0, skipped: [] });
    return response([]);
  });
  renderDocs();
  await screen.findByText('/notes.md');
  fireEvent.click(screen.getByRole('button', { name: 'Reindex collection' }));
  expect(await screen.findByText(/Reindex finished: 1 sources → 2 chunks stored/)).toBeVisible();
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/docs/docs/index', expect.objectContaining({ method: 'POST', body: JSON.stringify({ paths: ['/notes.md'], replace: false }) })));
});

test('docs page hides reindex when collection vectors are already compatible', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 1, sources: [{ source: '/notes.md', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z', chunkIndexes: [0, 1], chunks: [], text: 'first chunk\n\nsecond chunk' }] });
    return response([]);
  });
  renderDocs();
  await screen.findByText('/notes.md');
  expect(screen.queryByRole('button', { name: 'Reindex collection' })).toBeNull();
});

test('docs page surfaces unauthorized as the auth screen', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') {
      return Promise.resolve(new Response(JSON.stringify({ success: false, error: { code: 'UNAUTHORIZED', message: 'Invalid or missing API key' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
    }
    return response([]);
  });
  renderDocs();
  expect(await screen.findByRole('heading', { name: 'Memory API key' })).toBeVisible();
});

test('links switch between memory and docs pages', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/embedding') return response(embedding);
    if (url === '/api/embedding/status') return response(embeddingStatus);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/browse') return response({ topicKey: 'docs', total: 0, sources: [] });
    return response([]);
  });
  render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('link', { name: /docs console/i }));
  expect(await screen.findByText('Docs Console')).toBeVisible();
  fireEvent.click(await screen.findByRole('link', { name: /memory console/i }));
  expect(await screen.findByText('Memory Console')).toBeVisible();
});
