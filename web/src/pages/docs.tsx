import { FormEvent, KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, DocChunk, DocCollection, DocSourceBundle, DocSourceMatch, EmbeddingRuntime, EmbeddingStatus, VectorCompatibility, setApiKey } from '../api';
import { KeyScreen } from '../components/KeyScreen';

export default function DocsPage() {
  const [collections, setCollections] = useState<DocCollection[]>([]);
  const [collection, setCollection] = useState('');
  const [sources, setSources] = useState<DocSourceBundle[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [chunks, setChunks] = useState<DocChunk[]>([]);
  const [searchSources, setSearchSources] = useState<DocSourceMatch[]>([]);
  const [indexPaths, setIndexPaths] = useState('');
  const [replace, setReplace] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [indexed, setIndexed] = useState('');
  const [vectorCompatibility, setVectorCompatibility] = useState<VectorCompatibility>();
  const [embeddingRuntime, setEmbeddingRuntime] = useState<EmbeddingRuntime>();
  const [embeddingStatus, setEmbeddingStatus] = useState<EmbeddingStatus>();
  const [needsKey, setNeedsKey] = useState(false);
  const requestRef = useRef<{ sequence: number; controller?: AbortController }>({ sequence: 0 });
  const [selectedSource, setSelectedSource] = useState<SelectedDocSource>();
  const dialogRef = useRef<HTMLElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const handleError = useCallback((value: unknown) => {
    if (value instanceof ApiError && value.status === 401) setNeedsKey(true);
    setError(value instanceof Error ? value.message : String(value));
  }, []);

  const loadCollections = useCallback(async () => {
    try {
      const next = await api.docCollections();
      setCollections(next);
      setCollection((current) => current || next[0]?.topicKey || '');
      setNeedsKey(false); setError('');
    } catch (e) { handleError(e); } finally { setLoading(false); }
  }, [handleError]);

  const loadSources = useCallback(async (target = collection, nextOffset = 0) => {
    if (!target) { setSources([]); setTotal(0); setVectorCompatibility(undefined); return; }
    requestRef.current.controller?.abort();
    const controller = new AbortController();
    const sequence = ++requestRef.current.sequence;
    requestRef.current.controller = controller;
    setLoading(true); setError('');
    try {
        const result = await api.docBrowse(target, controller.signal);
      if (sequence !== requestRef.current.sequence) return;
       setSources(result.sources);
      setTotal(result.total);
      setVectorCompatibility(result.vectorCompatibility);
      setQuery('');
      setChunks([]);
      setSearchSources([]);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && sequence === requestRef.current.sequence) handleError(e);
    } finally { if (sequence === requestRef.current.sequence) setLoading(false); }
  }, [collection, handleError]);
  useEffect(() => { void loadCollections(); }, [loadCollections]);
  useEffect(() => { void loadSources(); }, [collection, loadSources]);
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
  const closeDialog = useCallback(() => { setSelectedSource(undefined); }, []);
  const openDialog = (action: () => void) => { openerRef.current = document.activeElement as HTMLElement | null; action(); };
  useEffect(() => {
    if (!selectedSource) return;
    const dialog = dialogRef.current;
    const focusable = dialog?.querySelector<HTMLElement>('[autofocus], button, input, textarea, select');
    focusable?.focus();
    return () => openerRef.current?.focus();
  }, [selectedSource]);
  const dialogKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); closeDialog(); return; }
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')];
    if (!focusable.length) return;
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };

  const selectCollection = (topicKey: string) => {
    requestRef.current.controller?.abort();
    requestRef.current.sequence += 1;
    setQuery('');
    setChunks([]);
    setSearchSources([]);
    setIndexed('');
    setError('');
    if (topicKey === collection) {
      void loadSources(topicKey);
      return;
    }
    setSources([]);
    setTotal(0);
    setVectorCompatibility(undefined);
    setCollection(topicKey);
  };

  const createCollection = () => {
    const topicKey = prompt('Enter the topic key for the new doc collection.')?.trim();
    if (!topicKey) return;
    selectCollection(topicKey);
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    if (!query.trim() || !collection) return;
    requestRef.current.controller?.abort();
    const controller = new AbortController();
    const sequence = ++requestRef.current.sequence;
    requestRef.current.controller = controller;
    setLoading(true); setError('');
    try {
      const result = await api.docSearch(collection, query, controller.signal);
      if (sequence !== requestRef.current.sequence) return;
       setChunks(result.chunks); setSearchSources(result.sources); setTotal(result.total);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && sequence === requestRef.current.sequence) handleError(e);
    } finally { if (sequence === requestRef.current.sequence) setLoading(false); }
  };
  const clearSearch = () => { setQuery(''); setChunks([]); setSearchSources([]); void loadSources(collection); };
  const indexFiles = async (event: FormEvent) => {
    event.preventDefault();
    const paths = indexPaths.split('\n').map((item) => item.trim()).filter(Boolean);
    if (paths.length === 0) return;
    if (!collection) return;
    setIndexing(true); setError(''); setIndexed('');
    try {
      const result = await api.docIndex(collection, paths, replace);
      setIndexed(`Indexed ${result.filesScanned} files → ${result.chunksStored} chunks${result.unchanged ? ` (${result.unchanged} unchanged)` : ''}${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.`);
      setIndexPaths('');
      await loadCollections();
      if (collection) await loadSources(collection);
    } catch (e) { handleError(e); } finally { setIndexing(false); }
  };
  const reindexCollection = async () => {
    if (!collection || sources.length === 0) return;
    setReindexing(true); setError(''); setIndexed('');
    try {
      const result = await api.docIndex(collection, sources.map((source) => source.source), false);
      setIndexed(`Reindex finished: ${result.filesScanned} sources → ${result.chunksStored} chunks stored${result.unchanged ? ` (${result.unchanged} unchanged)` : ''}${result.skipped.length ? `, ${result.skipped.length} skipped` : ''}.`);
      await loadCollections();
      await loadSources(collection);
    } catch (e) { handleError(e); } finally { setReindexing(false); }
  };
  const removeSource = async (source: string) => {
    if (!collection || !confirm(`Delete source “${source}” from this collection?`)) return;
    try {
      await api.docDeleteSource(collection, source);
      closeDialog();
      await loadSources(collection);
      await loadCollections();
    } catch (e) { handleError(e); }
  };
  const removeCollection = async () => {
    const confirmation = prompt(`Type “${collection}” to delete this collection and every chunk in it.`);
    if (confirmation !== collection) return;
    try {
      await api.docDeleteCollection(collection);
      setCollection(''); setSources([]); setTotal(0); setChunks([]); setSearchSources([]); setSelectedSource(undefined);
      await loadCollections();
    } catch (e) { handleError(e); }
  };

  if (needsKey) return <KeyScreen onUnlock={() => { setLoading(true); void loadCollections(); }} onForget={() => void loadCollections()} />;

  return <div className="shell">
    <aside>
      <header><div className="mark">D</div><div><span className="eyebrow">Local index</span><h1>Docs Console</h1></div></header>
      <EmbeddingCard runtime={embeddingRuntime} status={embeddingStatus} />
      <Link className="quiet view-switch" to="/">← Memory console</Link>
      <nav aria-label="Collections"><div className="nav-head"><span className="nav-label">Collections · {collections.length}</span><button type="button" className="quiet" onClick={createCollection}>Create</button></div>{collections.map((item) => <button key={item.topicKey} className={collection === item.topicKey ? 'active' : ''} onClick={() => selectCollection(item.topicKey)}><span>{item.topicKey}</span><b>{item.chunkCount}</b></button>)}</nav>
      <button className="forget quiet" onClick={() => { setApiKey(''); location.reload(); }}>Forget API key</button>
    </aside>
    <main>
      <header className="workspace-head"><div><span className="eyebrow">Collection</span><h2>{collection || 'No collections yet'}</h2><p>{total} {query ? 'search results' : 'chunks'}{collection && ` in ${collection}`}</p></div>{collection && <div className="workspace-actions">{vectorCompatibility && <button className="quiet" disabled={reindexing || indexing || sources.length === 0} onClick={() => void reindexCollection()}>{reindexing ? 'Reindexing…' : 'Reindex collection'}</button>}<button className="danger quiet" disabled={reindexing || indexing} onClick={removeCollection}>Delete collection</button></div>}</header>
      {error && <div className="alert" role="alert">{error} <button className="quiet" onClick={() => { setError(''); void loadCollections(); }}>Retry</button></div>}
{collection && vectorCompatibility && <div className="alert" role="status">Vector compatibility: {vectorCompatibility.compatibleCount} compatible, {vectorCompatibility.incompatibleCount} incompatible, {vectorCompatibility.legacyCount} legacy.</div>}
      {collection && <form className="index-form" onSubmit={indexFiles}><label htmlFor="index-paths">Index files, directories, or http/https URLs</label><div className="index-row"><textarea id="index-paths" rows={3} value={indexPaths} onChange={(e) => setIndexPaths(e.target.value)} placeholder={'/path/to/notes.md\n/path/to/dir\nhttps://example.com/article'} /><label className="replace"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace</label><button disabled={indexing || reindexing || !indexPaths.trim()}>{indexing ? 'Indexing…' : 'Index'}</button></div>{indexed && <p className="indexed" role="status">{indexed}</p>}</form>}
      {collection && <form className="search" onSubmit={search}><label className="sr-only" htmlFor="doc-search">Search this collection</label><input id="doc-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${collection} chunks`} /><button>Search</button>{query && <button type="button" className="quiet" onClick={clearSearch}>Clear</button>}</form>}
      <section className="records" aria-busy={loading}>
        {loading ? <p className="empty">Reading collection…</p>
          : query ? searchSources.length > 0
            ? searchSources.map((source) => <button className="record" key={source.source} onClick={() => openDialog(() => setSelectedSource(toSelectedSearchSource(source)))}><div><span className="type">source group</span><time>{source.matchedChunkIndexes.length} matched · {source.totalChunks} total chunks</time></div><h3>{source.source}</h3><p className="assembled-meta">matched {fmtChunkRange(source.matchedChunkIndexes)} · showing {fmtChunkRange(source.includedChunkIndexes)}</p><p className="preview-text">{source.text}</p><footer><span>{source.chunks.length} chunks shown</span><span>Open full content</span></footer></button>)
            : chunks.length === 0 ? <div className="empty"><b>No matching chunks</b><span>Try a more specific phrase or clear search.</span></div>
            : chunks.map((chunk) => <article className="record" key={chunk.id}><div><span className="type">{basename(chunk.source)}</span><time>chunk #{chunk.chunkIndex}</time></div><h3>{chunk.text.slice(0, 80)}</h3><p>{chunk.text}</p><footer><span>hybrid {fmtScore(chunk.hybridScore)}</span><span>vector #{chunk.vectorRank ?? '—'} · fts #{chunk.ftsRank ?? '—'}</span></footer></article>)
: sources.length === 0 ? <div className="empty"><b>This collection is empty</b><span>Index files, directories, or http/https URLs to create chunks.</span></div>
              : sources.map((source) => <button className="record" key={source.source} onClick={() => openDialog(() => setSelectedSource(toSelectedBrowseSource(source)))}><div><span className="type">source group</span><time>{source.chunkCount} chunks · {formatDate(source.updatedAt)}</time></div><h3>{source.source}</h3><p className="assembled-meta">showing {fmtChunkRange(source.chunkIndexes)}</p><p className="preview-text">{source.text}</p><footer><span>{source.chunkCount} chunks in source</span><span>Open full content</span></footer></button>)}
      </section>
    </main>
    {selectedSource && <div className="drawer-backdrop" onMouseDown={(e) => { if (e.currentTarget === e.target) closeDialog(); }}><section ref={dialogRef} className="drawer" role="dialog" aria-modal="true" aria-label="Document detail" onKeyDown={dialogKeyDown}>
      <DocDetail source={selectedSource} onClose={closeDialog} onDelete={() => void removeSource(selectedSource.source)} />
    </section></div>}
  </div>;
}

function EmbeddingCard({ runtime, status }: { runtime?: EmbeddingRuntime; status?: EmbeddingStatus }) {
  if (!runtime && !status) return null;
  return <div className="runtime-card"><span className="eyebrow">Embedding</span><strong>{runtime?.backend ?? status?.backend}</strong><span>{runtime?.embeddingModel ?? status?.embeddingModel}</span>{runtime ? <small>{runtime.dimension}d</small> : <small>{status?.message}{typeof status?.progress === 'number' ? ` ${Math.round(status.progress * 100)}%` : ''}</small>}{status?.file && status.state === 'loading' && <small>{status.file}</small>}{status?.state === 'error' && status.error && <small>{status.error}</small>}</div>;
}

function DocDetail({ source, onClose, onDelete }: { source: SelectedDocSource; onClose(): void; onDelete(): void }) {
  return <article className="detail"><header><div><span className="eyebrow">Source group</span><h2>{source.source}</h2></div><button className="quiet" onClick={onClose}>Close</button></header><p className="content">{source.text}</p><dl><Meta label="Mode" value={source.mode}/><Meta label="Shown chunks" value={fmtChunkRange(source.includedChunkIndexes)}/><Meta label="Matched chunks" value={fmtChunkRange(source.matchedChunkIndexes)}/><Meta label="Total chunks" value={source.totalChunks}/>{source.updatedAt && <Meta label="Updated" value={formatDate(source.updatedAt)}/>}</dl><footer><button className="danger quiet" onClick={onDelete}>Delete source</button></footer></article>;
}

function Meta({ label, value }: { label: string; value: string | number }) { return <div><dt>{label}</dt><dd>{value}</dd></div>; }

function basename(value: string) { return value.split('/').filter(Boolean).pop() ?? value; }
function fmtScore(value?: number) { return value === undefined ? '—' : value.toFixed(4); }
function formatDate(value: string) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : date.toLocaleString(); }
function fmtChunkRange(value: number[]) { return value.length === 0 ? 'none' : value.map((index) => `#${index}`).join(', '); }
function toSelectedBrowseSource(source: DocSourceBundle): SelectedDocSource {
  return { source: source.source, text: source.text, includedChunkIndexes: source.chunkIndexes, matchedChunkIndexes: source.chunkIndexes, totalChunks: source.chunkCount, updatedAt: source.updatedAt, mode: 'browse' };
}
function toSelectedSearchSource(source: DocSourceMatch): SelectedDocSource {
  return { source: source.source, text: source.text, includedChunkIndexes: source.includedChunkIndexes, matchedChunkIndexes: source.matchedChunkIndexes, totalChunks: source.totalChunks, mode: 'search' };
}

type SelectedDocSource = {
  source: string;
  text: string;
  includedChunkIndexes: number[];
  matchedChunkIndexes: number[];
  totalChunks: number;
  updatedAt?: string;
  mode: 'browse' | 'search';
};
