import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MemoryForm } from './MemoryForm';
import type { Memory } from '../api';

test('allows creating a lower-importance working memory', async () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  render(<MemoryForm onSubmit={submit} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'A durable fact' } });
  fireEvent.change(screen.getByLabelText('Importance'), { target: { value: '6' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Create memory' }).closest('form')!);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ importance: 6 }));
});

test('allows editing an existing low-importance memory', async () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  const memory = {
    id: 'm1', topic: 'project', topicKey: 'project', content: 'Existing', summary: 'Existing',
    memoryType: 'Fact', importance: 2, tier: 'working', tags: [], people: [], status: 'active', supersedes: [], supersededBy: [], confidence: 0.8,
    source: null, sourceConversation: null, validFrom: '', validTo: null, createdAt: '', updatedAt: '', lastAccess: '', accessCount: 0, version: 1, decay: 0.01,
  } satisfies Memory;
  render(<MemoryForm memory={memory} onSubmit={submit} onCancel={() => {}} />);
  expect(screen.getByLabelText('Importance')).toHaveAttribute('min', '0');
  fireEvent.submit(screen.getByRole('button', { name: 'Save changes' }).closest('form')!);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ importance: 2 }));
});
