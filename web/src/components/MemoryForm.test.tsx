import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { MemoryForm } from './MemoryForm';
import type { Memory } from '../api';

test('rejects low importance and does not submit an override', async () => {
  const submit = vi.fn();
  render(<MemoryForm onSubmit={submit} onCancel={() => {}} />);
  fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'A durable fact' } });
  fireEvent.change(screen.getByLabelText('Importance'), { target: { value: '6' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Create memory' }).closest('form')!);
  expect(await screen.findByRole('alert')).toHaveTextContent('between 7 and 10');
  expect(submit).not.toHaveBeenCalled();
});

test('allows editing an existing low-importance memory', async () => {
  const submit = vi.fn().mockResolvedValue(undefined);
  const memory = {
    id: 'm1', topic: 'project', topicKey: 'project', content: 'Existing', summary: 'Existing',
    memoryType: 'Fact', importance: 2, tags: [], people: [], status: 'active', confidence: 0.8,
    source: null, sourceConversation: null, createdAt: '', updatedAt: '', lastAccess: '', accessCount: 0, version: 1, decay: 0.01,
  } satisfies Memory;
  render(<MemoryForm memory={memory} onSubmit={submit} onCancel={() => {}} />);
  expect(screen.getByLabelText('Importance')).toHaveAttribute('min', '0');
  fireEvent.submit(screen.getByRole('button', { name: 'Save changes' }).closest('form')!);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ importance: 2 }));
});
