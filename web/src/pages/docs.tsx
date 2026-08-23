import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, api, DocChunk, DocCollection, DocSourceSummary, setApiKey } from '../api';
import { KeyScreen } from '../components/KeyScreen';

export default function DocsPage() {
  const [collections, setCollections] = useState<DocCollection[]>([]);
  const [collection, setCollection] = useState('');
  const [sources, setSources] = useState<DocSourceSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [chunks, setChunks] = useState<DocChunk[]>([]);
  const [indexPaths, setIndexPaths] = useState('');
  const [replace, setReplace] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [indexed, setIndexed] = useState('');
  const [needsKey, setNeedsKey] = useState(false);
  const requestRef = useRef<{ sequence: number; controller?: AbortController }>({ sequence: 0 });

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
    if (!target) { setSources([]); setTotal(0); return; }
    requestRef.current.controller?.abort();
    const controller = new AbortController();
    const sequence = ++requestRef.current.sequence;
    requestRef.current.controller = controller;
    setLoading(true); setError('');
    try {
      const result = await api.docSources(target, controller.signal);
      if (sequence !== requestRef.current.sequence) return;
      setSources(result.sources);
      setTotal(result.total);
      setQuery('');
      setChunks([]);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && sequence === requestRef.current.sequence) handleError(e);
    } finally { if (sequence === requestRef.current.sequence) setLoading(false); }
  }, [collection, handleError]);
  useEffect(() => { void loadCollections(); }, [loadCollections]);
  useEffect(() => { void loadSources(); }, [collection, loadSources]);
  useEffect(() => () => requestRef.current.controller?.abort(), []);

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
      setChunks(result.chunks); setTotal(result.total); setSources([]);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError') && sequence === requestRef.current.sequence) handleError(e);
    } finally { if (sequence === requestRef.current.sequence) setLoading(false); }
  };
  const clearSearch = () => { setQuery(''); setChunks([]); void loadSources(collection); };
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
  const removeSource = async (source: string) => {
    if (!collection || !confirm(`Delete source “${source}” from this collection?`)) return;
    try {
      await api.docDeleteSource(collection, source);
      await loadSources(collection);
      await loadCollections();
    } catch (e) { handleError(e); }
  };
  const removeCollection = async () => {
    const confirmation = prompt(`Type “${collection}” to delete this collection and every chunk in it.`);
    if (confirmation !== collection) return;
    try {
      await api.docDeleteCollection(collection);
      setCollection(''); setSources([]); setTotal(0); setChunks([]);
      await loadCollections();
    } catch (e) { handleError(e); }
  };

  if (needsKey) return <KeyScreen onUnlock={() => { setLoading(true); void loadCollections(); }} onForget={() => void loadCollections()} />;

  return <div className="shell">
    <aside>
      <header><div className="mark">D</div><div><span className="eyebrow">Local index</span><h1>Docs Console</h1></div></header>
      <Link className="quiet view-switch" to="/">← Memory console</Link>
      <nav aria-label="Collections"><span className="nav-label">Collections · {collections.length}</span>{collections.map((item) => <button key={item.topicKey} className={collection === item.topicKey ? 'active' : ''} onClick={() => { requestRef.current.controller?.abort(); requestRef.current.sequence += 1; setCollection(item.topicKey); }}><span>{item.topicKey}</span><b>{item.chunkCount}</b></button>)}</nav>
      <button className="forget quiet" onClick={() => { setApiKey(''); location.reload(); }}>Forget API key</button>
    </aside>
    <main>
      <header className="workspace-head"><div><span className="eyebrow">Collection</span><h2>{collection || 'No collections yet'}</h2><p>{total} {query ? 'search results' : 'chunks'}{collection && ` in ${collection}`}</p></div>{collection && <button className="danger quiet" onClick={removeCollection}>Delete collection</button>}</header>
      {error && <div className="alert" role="alert">{error} <button className="quiet" onClick={() => { setError(''); void loadCollections(); }}>Retry</button></div>}
      {collection && <form className="index-form" onSubmit={indexFiles}><label htmlFor="index-paths">Index files, directories, or http/https URLs</label><div className="index-row"><textarea id="index-paths" rows={3} value={indexPaths} onChange={(e) => setIndexPaths(e.target.value)} placeholder={'/path/to/notes.md\n/path/to/dir\nhttps://example.com/article'} /><label className="replace"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace</label><button disabled={indexing || !indexPaths.trim()}>{indexing ? 'Indexing…' : 'Index'}</button></div>{indexed && <p className="indexed" role="status">{indexed}</p>}</form>}
      {collection && <form className="search" onSubmit={search}><label className="sr-only" htmlFor="doc-search">Search this collection</label><input id="doc-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${collection} chunks`} /><button>Search</button>{query && <button type="button" className="quiet" onClick={clearSearch}>Clear</button>}</form>}
      <section className="records" aria-busy={loading}>
        {loading ? <p className="empty">Reading collection…</p>
          : query ? chunks.length === 0 ? <div className="empty"><b>No matching chunks</b><span>Try a more specific phrase or clear search.</span></div>
            : chunks.map((chunk) => <article className="record" key={chunk.id}><div><span className="type">{basename(chunk.source)}</span><time>chunk #{chunk.chunkIndex}</time></div><h3>{chunk.text.slice(0, 80)}</h3><p>{chunk.text}</p><footer><span>hybrid {fmtScore(chunk.hybridScore)}</span><span>vector #{chunk.vectorRank ?? '—'} · fts #{chunk.ftsRank ?? '—'}</span></footer></article>)
            : sources.length === 0 ? <div className="empty"><b>This collection is empty</b><span>Index files, directories, or http/https URLs to create chunks.</span></div>
              : sources.map((source) => <article className="record" key={source.source}><div><span className="type">source</span><time>{formatDate(source.updatedAt)}</time></div><h3>{source.source}</h3><p>{source.chunkCount} chunks</p><footer><span></span><button className="danger quiet" onClick={() => void removeSource(source.source)}>Delete source</button></footer></article>)}
      </section>
    </main>
  </div>;
}

function basename(value: string) { return value.split('/').filter(Boolean).pop() ?? value; }
function fmtScore(value?: number) { return value === undefined ? '—' : value.toFixed(4); }
function formatDate(value: string) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : date.toLocaleString(); }