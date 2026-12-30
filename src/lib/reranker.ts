import { randomUUID } from 'node:crypto';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { EMBEDDING_CACHE_DIR } from './memory-backend/config';

const MODEL = 'hindsight-ai/hs-rerank-1';
const REVISION = '6bc7caf42bfcd5873ed76309cd0785cb1f550f51';
const SNAPSHOT = path.join(EMBEDDING_CACHE_DIR, MODEL, REVISION);
const QUERY_TOKENS = 128;
export const RERANK_LIMIT = 12;

type TransformersModule = typeof import('@huggingface/transformers');
const importTransformers = new Function('return import("@huggingface/transformers")') as () => Promise<TransformersModule>;
type RerankRuntime = Awaited<ReturnType<typeof loadRuntime>>;
type RuntimeLoader = () => Promise<RerankRuntime>;
const RUNTIME_RETRY_MS = 60_000;
let runtime: Promise<RerankRuntime> | undefined;
let runtimeFailure: { retryAt: number } | undefined;
let runtimeLoader: RuntimeLoader = loadRuntime;
let clock: () => number = Date.now;

export function resetRerankerStateForTests(options: { loadRuntime?: RuntimeLoader; now?: () => number } = {}) {
  runtime = undefined;
  runtimeFailure = undefined;
  runtimeLoader = options.loadRuntime ?? loadRuntime;
  clock = options.now ?? Date.now;
}

async function hasFile(file: string) {
  try {
    await access(path.join(SNAPSHOT, file));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function cacheTokenizerFile(file: string) {
  if (await hasFile(file)) return;
  const response = await fetch(`https://huggingface.co/${MODEL}/resolve/${REVISION}/${file}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Could not fetch reranker ${file} (HTTP ${response.status})`);
  const temporaryPath = path.join(SNAPSHOT, `${file}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, Buffer.from(await response.arrayBuffer()));
    await rename(temporaryPath, path.join(SNAPSHOT, file));
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function loadRuntime() {
  const { AutoTokenizer, AutoModelForSequenceClassification } = await importTransformers();
  // Transformers.js probes the default revision during tokenizer discovery,
  // even when a pinned revision and a complete cache are provided.
  await mkdir(SNAPSHOT, { recursive: true });
  await Promise.all([cacheTokenizerFile('tokenizer.json'), cacheTokenizerFile('tokenizer_config.json')]);
  const tokenizer = await AutoTokenizer.from_pretrained(SNAPSHOT, { local_files_only: true });
  const cachedModel = await hasFile('config.json') && await hasFile('onnx/model.onnx');
  // The published model.onnx already quantizes the embedding table.
  const model = await AutoModelForSequenceClassification.from_pretrained(cachedModel ? SNAPSHOT : MODEL, {
    revision: REVISION,
    cache_dir: EMBEDDING_CACHE_DIR,
    local_files_only: cachedModel,
    dtype: 'fp32',
  });
  return { tokenizer, model };
}

export function limitRerankQuery(query: string, tokenizer: Pick<Awaited<ReturnType<typeof loadRuntime>>['tokenizer'], 'encode'>) {
  // Bound the query separately so pair truncation always leaves room for documents.
  const text = query.slice(0, 1000);
  const fits = (prefix: string) => tokenizer.encode(prefix, { add_special_tokens: false }).length <= QUERY_TOKENS;
  if (fits(text)) return text;

  let lower = 0;
  let upper = text.length;
  while (upper - lower > 1) {
    const midpoint = Math.floor((upper + lower) / 2);
    if (fits(text.slice(0, midpoint))) lower = midpoint;
    else upper = midpoint;
  }
  return text.slice(0, lower);
}

async function getRuntime(): Promise<RerankRuntime> {
  if (!runtime && runtimeFailure && clock() < runtimeFailure.retryAt) {
    throw new Error('Reranker model load failed recently; retry after cooldown');
  }
  if (!runtime) {
    const pending = runtimeLoader();
    const tracked = pending.catch((error) => {
      if (runtime === tracked) runtime = undefined;
      runtimeFailure = { retryAt: clock() + RUNTIME_RETRY_MS };
      throw error;
    });
    runtime = tracked;
    tracked.then(() => {
      if (runtime === tracked) runtimeFailure = undefined;
    }, () => {});
  }
  return runtime;
}

export async function rankCandidates(query: string, candidates: string[]) {
  const indices = candidates.map((_, index) => index);
  if (indices.length < 2) return { indices, applied: false };

  try {
    const { tokenizer, model } = await getRuntime();
    const boundedQuery = limitRerankQuery(query, tokenizer);
    const inputs = tokenizer(candidates.map(() => boundedQuery), {
      text_pair: candidates.map((text) => text.slice(0, 4000)),
      padding: true,
      truncation: true,
      max_length: 512,
    });
    const { logits } = await model(inputs);
    const scores = Array.from(logits.data as ArrayLike<number>);
    if (scores.length === candidates.length && scores.every(Number.isFinite)) {
      indices.sort((left, right) => scores[right] - scores[left]);
      return { indices, applied: true };
    }
  } catch {
    // Retrieval remains usable when the optional model cannot load or score.
  }
  return { indices, applied: false };
}

export async function rerankResults<T>(query: string, results: T[], text: (result: T) => string) {
  const head = results.slice(0, RERANK_LIMIT);
  const { indices, applied } = await rankCandidates(query, head.map(text));
  if (!applied) return { results, rerankApplied: false };

  // Keep the existing rank (including the memory lifecycle weights) in the blend.
  const combined = indices.map((index, rank) => ({ index, rank: rank + index / 2 }));
  combined.sort((left, right) => left.rank - right.rank || left.index - right.index);
  return {
    results: [...combined.map(({ index }) => head[index]), ...results.slice(RERANK_LIMIT)],
    rerankApplied: true,
  };
}
