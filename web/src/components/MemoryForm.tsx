import { FormEvent, useEffect, useState } from 'react';
import type { Memory, MemoryInput } from '../api';

const TYPES = ['Preference', 'Fact', 'Relationship', 'Goal', 'Decision', 'Task', 'Reflection'];
const defaults: MemoryInput = { content: '', summary: '', memoryType: 'Fact', importance: 8, tags: [], people: [], status: 'active', confidence: 0.8, source: '', sourceConversation: '' };

export function MemoryForm({ memory, onSubmit, onCancel }: { memory?: Memory; onSubmit(input: MemoryInput): Promise<void>; onCancel(): void }) {
  const [form, setForm] = useState<MemoryInput>(defaults);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setForm(memory ? {
      content: memory.content, summary: memory.summary, memoryType: memory.memoryType,
      importance: memory.importance, tags: memory.tags, people: memory.people,
      status: memory.status, confidence: memory.confidence, source: memory.source,
      sourceConversation: memory.sourceConversation,
    } : defaults);
  }, [memory]);
  const field = (key: keyof MemoryInput, value: unknown) => setForm((current) => ({ ...current, [key]: value }));
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    if (!form.content.trim()) return setError('Content is required.');
    const minimumImportance = memory ? 0 : 7;
    if (form.importance < minimumImportance || form.importance > 10) return setError(`Importance must be between ${minimumImportance} and 10.`);
    if (form.confidence < 0 || form.confidence > 1) return setError('Confidence must be between 0 and 1.');
    setSaving(true);
    try { await onSubmit(form); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setSaving(false); }
  };
  return <form className="memory-form" onSubmit={submit}>
    <header><div><span className="eyebrow">{memory ? 'Edit record' : 'New record'}</span><h2>{memory ? memory.summary : 'Capture durable memory'}</h2></div><button type="button" className="quiet" onClick={onCancel}>Close</button></header>
    {error && <p className="alert" role="alert">{error}</p>}
    <label>Content<textarea rows={6} value={form.content} onChange={(e) => field('content', e.target.value)} autoFocus required /></label>
    <label>Summary<input value={form.summary} onChange={(e) => field('summary', e.target.value)} placeholder="Generated from content when blank" /></label>
    <div className="form-grid">
      <label>Memory type<select value={form.memoryType} onChange={(e) => field('memoryType', e.target.value)}>{TYPES.map((type) => <option key={type}>{type}</option>)}</select></label>
      <label>Importance<input type="number" min={memory ? 0 : 7} max="10" step="1" value={form.importance} onChange={(e) => field('importance', Number(e.target.value))} /></label>
      <label>Status<input value={form.status} onChange={(e) => field('status', e.target.value)} /></label>
      <label>Confidence<input type="number" min="0" max="1" step="0.05" value={form.confidence} onChange={(e) => field('confidence', Number(e.target.value))} /></label>
    </div>
    <label>Tags <span>(comma separated)</span><input value={form.tags.join(', ')} onChange={(e) => field('tags', csv(e.target.value))} /></label>
    <label>People <span>(comma separated)</span><input value={form.people.join(', ')} onChange={(e) => field('people', csv(e.target.value))} /></label>
    <div className="form-grid">
      <label>Source<input value={form.source ?? ''} onChange={(e) => field('source', e.target.value || null)} /></label>
      <label>Source conversation<input value={form.sourceConversation ?? ''} onChange={(e) => field('sourceConversation', e.target.value || null)} /></label>
    </div>
    <footer><button type="button" className="quiet" onClick={onCancel}>Cancel</button><button disabled={saving}>{saving ? 'Saving…' : memory ? 'Save changes' : 'Create memory'}</button></footer>
  </form>;
}

function csv(value: string) { return [...new Set(value.split(',').map((item) => item.trim()).filter(Boolean))]; }
