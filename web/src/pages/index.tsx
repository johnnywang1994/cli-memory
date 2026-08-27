import { FormEvent, KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, EmbeddingRuntime, EmbeddingStatus, Memory, MemoryInput, MemoryListResult, MemorySearchResult, type MemoryTierFilter, VectorCompatibility, setApiKey, Topic } from '../api';
import { MemoryForm } from '../components/MemoryForm';
import { KeyScreen } from '../components/KeyScreen';

export default function MemoryPage() {
  const [topics, setTopics] = useState<Topic[]>([]);
  const [topic, setTopic] = useState('');
  const [rows, setRows] = useState<Memory[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [tierFilter, setTierFilter] = useState<MemoryTierFilter>('all');
  const [selected, setSelected] = useState<Memory>();
  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null);
  const [newTopic, setNewTopic] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [needsKey, setNeedsKey] = useState(false);
  const [vectorCompatibility, setVectorCompatibility] = useState<VectorCompatibility>();
  const [reindexHint, setReindexHint] = useState('');
  const [schemaMigrationRequired, setSchemaMigrationRequired] = useState(false);
  const [maintenanceLoading, setMaintenanceLoading] = useState(false);
  const [embeddingRuntime, setEmbeddingRuntime] = useState<EmbeddingRuntime>();
  const [embeddingStatus, setEmbeddingStatus] = useState<EmbeddingStatus>();
  const requestRef = useRef<{ sequence: number; controller?: AbortController }>({ sequence: 0 });
  const dialogRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const tierFilterRef = useRef<MemoryTierFilter>('all');

  const handleError = useCallback((value: unknown) => {
    if (value instanceof ApiError && value.status === 401) setNeedsKey(true);
    if (value instanceof ApiError && value.code === 'SCHEMA_MIGRATION_REQUIRED') setSchemaMigrationRequired(true);
    else setSchemaMigrationRequired(false);
    setError(value instanceof Error ? value.message : String(value));
  }, []);
  const applyMemoryResult = (result: MemoryListResult | MemorySearchResult, nextOffset = 0) => {
    setRows(result.memories);
    setTotal(result.total);
    setOffset(nextOffset);
    setVectorCompatibility(result.vectorCompatibility);
    setReindexHint(result.reindexHint ?? '');
    setSchemaMigrationRequired(false);
  };
  const loadTopics = useCallback(async () => {
    try {
      const next = await api.topics(); setTopics(next);
      setTopic((current) => current || next[0]?.topicKey || '');
      setNeedsKey(false); setError('');
    } catch (e) { handleError(e); } finally { setLoading(false); }
  }, [handleError]);
  useEffect(() => {
    tierFilterRef.current = tierFilter;
  }, [tierFilter]);
  const loadRows = useCallback(async (nextOffset = 0, targetTopic?: string) => {
    if (!targetTopic) { setRows([]); setTotal(0); return; }
    requestRef.current.controller?.abort();
    const controller = new AbortController();
    const sequence = ++requestRef.current.sequence;
    requestRef.current.controller = controller;
    setLoading(true); setError('');
    try {
      const result = await api.list(targetTopic, nextOffset, tierFilterRef.current, controller.signal);
      if (sequence !== requestRef.current.sequence) return;
      applyMemoryResult(result, nextOffset);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && sequence === requestRef.current.sequence) handleError(e);
    } finally { if (sequence === requestRef.current.sequence) setLoading(false); }
  }, [handleError]);
  const runSearch = useCallback(async (queryValue: string, targetTopic?: string) => {
    if (!queryValue.trim() || !targetTopic) return;

    requestRef.current.controller?.abort();
    const controller = new AbortController();
    const sequence = ++requestRef.current.sequence;
    requestRef.current.controller = controller;
    setLoading(true);
    try {
      const result = await api.search(targetTopic, queryValue, tierFilter, controller.signal);
      if (sequence !== requestRef.current.sequence) return;
      applyMemoryResult(result, 0);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && sequence === requestRef.current.sequence) handleError(e);
    } finally { if (sequence === requestRef.current.sequence) setLoading(false); }
  }, [tierFilter, handleError]);
  useEffect(() => { void loadTopics(); }, [loadTopics]);
  useEffect(() => {
    setSelected(undefined);
    setQuery('');
    setVectorCompatibility(undefined);
    setReindexHint('');
    setSchemaMigrationRequired(false);
    void loadRows(0, topic);
  }, [topic, loadRows]);
  useEffect(() => {
    if (!topic) {
      return;
    }

    setSelected(undefined);
    setVectorCompatibility(undefined);
    setReindexHint('');
    setSchemaMigrationRequired(false);
    if (query.trim()) {
      void runSearch(query, topic);
      return;
    }

    void loadRows(0, topic);
  }, [tierFilter]);
  useEffect(() => () => requestRef.current.controller?.abort(), []);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setInterval> | undefined;
    const refreshStatus = async () => {
      try {
        const status = await api.embeddingStatus();
        if (!active) return;
        setEmbeddingStatus(status);
        if (status.state !== 'loading' && timer) {
          clearInterval(timer);
          timer = undefined;
        }
      } catch (e) {
        if (active && e instanceof ApiError && e.status === 401) handleError(e);
      }
    };
    void refreshStatus();
    timer = setInterval(() => { void refreshStatus(); }, 1000);
    void api.embedding().then((runtime) => {
      if (!active) return;
      setEmbeddingRuntime(runtime);
      setEmbeddingStatus({ state: 'ready', backend: runtime.backend, embeddingModel: runtime.embeddingModel, phase: 'ready', message: `Embedding runtime ready: ${runtime.embeddingModel} (${runtime.dimension}d).`, updatedAt: new Date().toISOString(), progress: 1 });
      if (timer) clearInterval(timer);
    }).catch((e) => {
      if (active && e instanceof ApiError && e.status === 401) handleError(e);
    });
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [handleError]);

  const closeDialog = useCallback(() => { setSelected(undefined); setFormMode(null); }, []);
  const openDialog = (action: () => void) => { openerRef.current = document.activeElement as HTMLElement | null; action(); };
  useEffect(() => {
    if (!selected && !formMode) return;
    const dialog = dialogRef.current;
    const focusable = dialog?.querySelector<HTMLElement>('[autofocus], button, input, textarea, select');
    focusable?.focus();
    return () => openerRef.current?.focus();
  }, [selected, formMode]);
  const dialogKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); closeDialog(); return; }
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim() || !topic) return;
    await runSearch(query, topic);
  };
  const clearSearch = () => { setQuery(''); void loadRows(0, topic); };
  const migrateSchema = async () => {
    if (!topic) return;
    setMaintenanceLoading(true);
    setError('');
    try {
      await api.migrateSchema(topic);
      await loadRows(0, topic);
    } catch (e) {
      handleError(e);
    } finally {
      setMaintenanceLoading(false);
    }
  };
  const reindexTopic = async () => {
    if (!topic) return;
    const targetTopic = topic;
    setMaintenanceLoading(true);
    setError('');
    try {
      for (let batch = 0; batch < 1000; batch += 1) {
        const result = await api.reindex(targetTopic, 'stale');
        if (result.reindexed === 0 || result.total <= result.reindexed) {
          break;
        }
      }
      await loadRows(0, targetTopic);
    } catch (e) {
      handleError(e);
    } finally {
      setMaintenanceLoading(false);
    }
  };
  const save = async (input: MemoryInput) => {
    const targetTopic = formMode === 'create' ? (newTopic.trim() || topic) : selected?.topic;
    if (!targetTopic) throw new Error('Choose or enter a topic.');
    if (formMode === 'edit' && selected) await api.update(selected.topic, selected.id, input);
    else await api.create(targetTopic, input);
    setFormMode(null); setSelected(undefined); setNewTopic('');
    await loadTopics(); setTopic(targetTopic);
    if (targetTopic === topic) await loadRows(0);
  };
  const removeMemory = async () => {
    if (!selected || !confirm(`Delete memory “${selected.summary}”?`)) return;
    const memory = selected;
    try {
      await api.deleteMemory(memory.topic, memory.id); closeDialog();
      if (memory.topic === topic) await loadRows(offset, memory.topic);
      await loadTopics();
    } catch (e) { closeDialog(); handleError(e); }
  };
  const removeTopic = async () => {
    const confirmation = prompt(`Type “${topic}” to delete this topic and every memory in it.`);
    if (confirmation !== topic) return;
    try { await api.deleteTopic(topic); setTopic(''); setSelected(undefined); await loadTopics(); }
    catch (e) { handleError(e); }
  };

  if (needsKey) return <KeyScreen onUnlock={() => { setLoading(true); void loadTopics(); }} onForget={() => void loadTopics()} />;

  return <div className="shell">
    <aside>
      <header><div className="mark">M</div><div><span className="eyebrow">Local index</span><h1>Memory Console</h1></div></header>
      <EmbeddingCard runtime={embeddingRuntime} status={embeddingStatus} />
      <Link className="quiet view-switch" to="/docs">Docs console →</Link>
      <button className="new" onClick={() => openDialog(() => setFormMode('create'))}>＋ New memory</button>
      <nav aria-label="Topics"><span className="nav-label">Topics · {topics.length}</span>{topics.map((item) => <button key={item.topicKey} className={topic === item.topicKey ? 'active' : ''} onClick={() => { requestRef.current.controller?.abort(); requestRef.current.sequence += 1; setTopic(item.topicKey); }}><span>{item.topicKey}</span><b>{item.memoryCount}</b></button>)}</nav>
      <button className="forget quiet" onClick={() => { setApiKey(''); location.reload(); }}>Forget API key</button>
    </aside>
    <main>
       <header className="workspace-head"><div><span className="eyebrow">Topic</span><h2>{topic || 'No topics yet'}</h2><p>{total} {query ? 'search results' : 'memories'}{topic && ` in ${topic}`}</p></div>{topic && <button className="danger quiet" onClick={removeTopic}>Delete topic</button>}</header>
      {error && <div className="alert" role="alert">{error} <button className="quiet" onClick={() => { setError(''); void loadTopics(); }}>Retry</button></div>}
      {topic && (schemaMigrationRequired || vectorCompatibility) && <div className="alert" role="status">
        {schemaMigrationRequired
          ? <>This topic needs a schema migration before it can be read safely. <button disabled={maintenanceLoading} onClick={() => void migrateSchema()}>{maintenanceLoading ? 'Migrating…' : 'Migrate schema'}</button></>
          : <>
              <span>
                Vector compatibility: {vectorCompatibility?.compatibleCount ?? 0} compatible, {vectorCompatibility?.incompatibleCount ?? 0} incompatible, {vectorCompatibility?.legacyCount ?? 0} legacy.
              </span>
              {reindexHint && <span> {reindexHint}</span>}
              <button disabled={maintenanceLoading} onClick={() => void reindexTopic()}>{maintenanceLoading ? 'Reindexing…' : 'Reindex stale vectors'}</button>
            </>}
      </div>}
      {topic && <form className="search" onSubmit={search}><label className="sr-only" htmlFor="search">Search this topic</label><input id="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${topic} only`} /><label className="sr-only" htmlFor="tier-filter">Filter by tier</label><select id="tier-filter" value={tierFilter} onChange={(e) => setTierFilter(e.target.value as MemoryTierFilter)}><option value="all">All tiers</option><option value="long-term">Long-term</option><option value="working">Working</option></select><button>Search</button>{query && <button type="button" className="quiet" onClick={clearSearch}>Clear</button>}</form>}
      <section className="records" aria-busy={loading}>
        {loading ? <p className="empty">Reading memory index…</p> : rows.length === 0 ? <div className="empty"><b>{query ? 'No matching memories' : 'This topic is empty'}</b><span>{query ? 'Try a more specific phrase or clear search.' : 'Create the first record.'}</span></div> : rows.map((memory) => <button className="record" key={memory.id} onClick={() => openDialog(() => setSelected(memory))}><div><span className="type">{memory.memoryType}</span><time>{formatDate(memory.updatedAt)}</time></div><h3>{memory.summary}</h3><p>{memory.content}</p><footer><span>{memory.tier} · importance {memory.importance}</span><span>{memory.tags.slice(0, 3).join(' · ') || 'untagged'}</span></footer></button>)}
      </section>
      {!query && total > 50 && <div className="pagination"><button disabled={offset === 0} onClick={() => void loadRows(Math.max(0, offset - 50))}>Previous</button><span>{offset + 1}–{Math.min(offset + 50, total)} of {total}</span><button disabled={offset + 50 >= total} onClick={() => void loadRows(offset + 50)}>Next</button></div>}
    </main>
    {(selected || formMode) && <div className="drawer-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) closeDialog(); }}><section ref={dialogRef} className="drawer" role="dialog" aria-modal="true" aria-label={formMode ? 'Memory editor' : 'Memory detail'} onKeyDown={dialogKeyDown}>
      {formMode ? <><MemoryForm memory={formMode === 'edit' ? selected : undefined} onSubmit={save} onCancel={closeDialog} />{formMode === 'create' && <label className="topic-target">Topic<input value={newTopic} onChange={(e) => setNewTopic(e.target.value)} placeholder={topic || 'new topic name'} /><span>Leave blank to use the selected topic.</span></label>}</> : selected && <Detail memory={selected} onClose={closeDialog} onEdit={() => setFormMode('edit')} onDelete={() => void removeMemory()} />}
    </section></div>}
  </div>;
}

function EmbeddingCard({ runtime, status }: { runtime?: EmbeddingRuntime; status?: EmbeddingStatus }) {
  if (!runtime && !status) return null;

  const backend = runtime?.backend ?? status?.backend;
  const model = runtime?.embeddingModel ?? status?.embeddingModel;
  const progress = typeof status?.progress === 'number' ? ` ${Math.round(status.progress * 100)}%` : '';

  return (
    <div className="runtime-card">
      <span className="eyebrow">Embedding</span>
      <strong>{backend}</strong>
      <span>{model}</span>
      {runtime ? <small>{runtime.dimension}d</small> : <small>{status?.message}{progress}</small>}
      {status?.file && status.state === 'loading' && <small>{status.file}</small>}
      {status?.state === 'error' && status.error && <small>{status.error}</small>}
    </div>
  );
}

function Detail({ memory, onClose, onEdit, onDelete }: { memory: Memory; onClose(): void; onEdit(): void; onDelete(): void }) {

  return (
    <article className="detail">
      <header>
        <div>
          <span className="eyebrow">{memory.memoryType} · {memory.tier} · importance {memory.importance}</span>
          <h2>{memory.summary}</h2>
        </div>
        <button className="quiet" onClick={onClose}>Close</button>
      </header>
      <p className="content">{memory.content}</p>
      <dl>
        <Meta label="Topic" value={memory.topic} />
        <Meta label="Tier" value={memory.tier} />
        <Meta label="Status" value={memory.status} />
        <Meta label="Supersedes" value={memory.supersedes.join(', ') || '—'} />
        <Meta label="Superseded by" value={memory.supersededBy.join(', ') || '—'} />
        <Meta label="Tags" value={memory.tags.join(', ') || '—'} />
        <Meta label="People" value={memory.people.join(', ') || '—'} />
        <Meta label="Confidence" value={memory.confidence} />
        <Meta label="Source" value={memory.source || '—'} />
        <Meta label="Source conversation" value={memory.sourceConversation || '—'} />
        <Meta label="Valid from" value={formatDate(memory.validFrom || '—')} />
        <Meta label="Valid to" value={formatDate(memory.validTo || '—')} />
        <Meta label="Created" value={formatDate(memory.createdAt)} />
        <Meta label="Updated" value={formatDate(memory.updatedAt)} />
        <Meta label="Last access" value={formatDate(memory.lastAccess)} />
        <Meta label="Access count" value={memory.accessCount} />
        <Meta label="Version" value={memory.version} />
        <Meta label="Decay" value={memory.decay} />
        <Meta label="ID" value={memory.id} />
      </dl>
      <footer>
        <button className="danger quiet" onClick={onDelete}>Delete</button>
        <button onClick={onEdit}>Edit memory</button>
      </footer>
    </article>
  );
}

function Meta({ label, value }: { label: string; value: string | number }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}
