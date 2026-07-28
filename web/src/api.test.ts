import { beforeEach, expect, test, vi } from 'vitest';
import { api, setApiKey } from './api';

beforeEach(() => { sessionStorage.clear(); setApiKey(''); vi.restoreAllMocks(); });
test('uses relative API URLs and session bearer auth', async () => {
  setApiKey('secret');
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }));
  await api.topics();
  expect(fetchMock).toHaveBeenCalledWith('/api/topics', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer secret' }) }));
  expect(localStorage.length).toBe(0);
});
