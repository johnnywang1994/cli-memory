import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, test, vi } from 'vitest';
import App from '../App';

const response = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify({ success: status < 400, data }), { status, headers: { 'content-type': 'application/json' } }));

const collection = { topicKey: 'docs', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z' };

const renderDocs = () => render(<MemoryRouter initialEntries={['/docs']}><App /></MemoryRouter>);

test('docs page lists collections', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/sources') return response({ topicKey: 'docs', total: 2, sources: [{ source: '/notes.md', chunkCount: 2, updatedAt: '2026-01-01T00:00:00.000Z' }] });
    return response([]);
  });
  renderDocs();
  expect(await screen.findByText('Docs Console')).toBeVisible();
  expect(await screen.findByRole('button', { name: /docs 2/i })).toBeVisible();
  expect(await screen.findByText('/notes.md')).toBeVisible();
});

test('docs search renders chunk results', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/sources') return response({ topicKey: 'docs', total: 0, sources: [] });
    if (url === '/api/docs/docs/search') return response({
      topicKey: 'docs', query: 'cache', total: 1,
      chunks: [{ id: 'c1', topicKey: 'docs', source: '/notes.md', chunkIndex: 0, text: 'How to invalidate the cache', metadata: {}, distance: 0.5, hybridScore: 0.02, vectorRank: 1, ftsRank: 1 }],
    });
    return response([]);
  });
  renderDocs();
  const input = await screen.findByPlaceholderText(/Search docs chunks/);
  fireEvent.change(input, { target: { value: 'cache' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect((await screen.findAllByText(/How to invalidate the cache/)).length).toBeGreaterThan(0);
});

test('docs index posts paths and reports indexed chunks', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/sources') return response({ topicKey: 'docs', total: 0, sources: [] });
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

test('docs page surfaces unauthorized as the auth screen', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = String(input);
    if (url === '/api/topics') return response([]);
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
    if (url === '/api/docs/collections') return response([collection]);
    if (url === '/api/docs/docs/sources') return response({ topicKey: 'docs', total: 0, sources: [] });
    return response([]);
  });
  render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('link', { name: /docs console/i }));
  expect(await screen.findByText('Docs Console')).toBeVisible();
  fireEvent.click(await screen.findByRole('link', { name: /memory console/i }));
  expect(await screen.findByText('Memory Console')).toBeVisible();
});