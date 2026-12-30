import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import { clearDaemonMetadata, getRuntimeConfigFingerprint, writeDaemonMetadata } from './daemon';
import { getEmbeddingRuntimeStatus, type EmbeddingRuntimeStatus } from './memory-backend/embedding-status';
import { MEMORY_TYPE_VALUES, type MemoryRecord } from './memory-backend/types';
import { getActiveEmbeddingRuntime, type ActiveEmbeddingRuntime } from './memory-backend/embedding';
import * as memoryService from './memory';
import * as docsService from './docs';
import { invokeTool } from './tool-registry';

export type MemoryService = Pick<typeof memoryService,
  'listTopics' | 'storeMemory' | 'listMemories' | 'searchMemories' |
  'getMemory' | 'deleteMemory' | 'deleteTopic' | 'updateMemory' | 'supersedeMemory' |
  'migrateTopicSchema' | 'reindexTopic'>;

export type DocsService = Pick<typeof docsService,
'indexDocs' | 'indexDocContent' | 'searchDocs' | 'listDocs' | 'browseDocs' | 'deleteDocs' | 'deleteDocSource' | 'listDocCollections'>;

export type ServerOptions = {
  service?: MemoryService;
  docsService?: DocsService;
  embeddingRuntime?: () => Promise<ActiveEmbeddingRuntime>;
  embeddingStatus?: () => EmbeddingRuntimeStatus;
  apiOnly?: boolean;
  webRoot?: string;
};

export type ServeOptions = ServerOptions & {
  port?: number;
  host?: string;
  dev?: boolean;
  uiPort?: number;
};

type ViteServer = { listen(): Promise<ViteServer>; close(): Promise<void>; httpServer: http.Server | null };

function ok(data: unknown) {
  return { success: true, data };
}

function fail(code: string, message: string, details: Record<string, unknown> = {}) {
  return { success: false, error: { code, message, ...details } };
}

/** Complete UI DTO with legacy row fields retained for existing clients. */
export function toMemoryDto(m: MemoryRecord) {
  return {
    id: m.id,
    topic: m.topicKey,
    topicKey: m.topicKey,
    content: m.content,
    text: m.content,
    summary: m.summary,
    memoryType: m.memoryType,
    importance: m.importance,
    tier: m.tier,
    tags: m.tags,
    people: m.people,
    status: m.status,
    supersedes: m.supersedes,
    supersededBy: m.supersededBy,
    confidence: m.confidence,
    source: m.source,
    sourceConversation: m.sourceConversation,
    validFrom: m.validFrom,
    validTo: m.validTo,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    lastReviewedAt: m.lastReviewedAt,
    lastAccess: m.lastAccess,
    accessCount: m.accessCount,
    version: m.version,
    decay: m.decay,
    embeddingModel: m.embeddingModel,
    embeddingVersion: m.embeddingVersion,
    metadata: {
      summary: m.summary,
      memoryType: m.memoryType,
      importance: m.importance,
      tier: m.tier,
      tags: m.tags,
      people: m.people,
      status: m.status,
      supersedes: m.supersedes,
      supersededBy: m.supersededBy,
      confidence: m.confidence,
      source: m.source,
      sourceConversation: m.sourceConversation,
      validFrom: m.validFrom,
      validTo: m.validTo,
      lastReviewedAt: m.lastReviewedAt,
      embeddingModel: m.embeddingModel,
      embeddingVersion: m.embeddingVersion,
    },
  };
}

function authMiddleware(req: express.Request, res: express.Response, next: express.NextFunction) {
  const apiKey = process.env.MEMORY_API_KEY;
  if (!apiKey) return next();
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ') || header.slice(7) !== apiKey) {
    res.status(401).json(fail('UNAUTHORIZED', 'Invalid or missing API key'));
    return;
  }
  next();
}

function asyncRoute(handler: (req: express.Request, res: express.Response) => Promise<void>) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    handler(req, res).catch(next);
  };
}

function readPageQuery(req: express.Request, defaultLimit = 50) {
  const limit = req.query.limit === undefined ? defaultLimit : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 || !Number.isInteger(offset) || offset < 0) {
    throw new Error('limit must be an integer from 1 to 1000 and offset must be a non-negative integer');
  }
  return { limit, offset };
}

function invalid(message: string): never {
  const error = new Error(message) as Error & { status: number };
  error.status = 400;
  throw error;
}

function validateString(value: unknown, name: string, options: { nullable?: boolean; nonempty?: boolean } = {}) {
  if (value === undefined) return undefined;
  if (value === null && options.nullable) return null;
  if (typeof value !== 'string') invalid(`${name} must be a string${options.nullable ? ' or null' : ''}`);
  if (options.nonempty && !value.trim()) invalid(`${name} must not be empty`);
  return value;
}

function validateNumber(value: unknown, name: string, min: number, max: number, integer = false) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(`${name} must be a finite number`);
  if (value < min || value > max || (integer && !Number.isInteger(value))) {
    invalid(`${name} must be ${integer ? 'an integer ' : ''}between ${min} and ${max}`);
  }
  return value;
}

function validateStringArray(value: unknown, name: string) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) invalid(`${name} must be an array of strings`);
  return value as string[];
}

function readCsvQuery(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  invalid('query parameter must be a comma-separated string');
}

function validateBoolean(value: unknown, name: string) {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') invalid(`${name} must be a boolean`);
  return value;
}

function memoryInput(body: unknown, requireContent: boolean) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('request body must be an object');
  const value = body as Record<string, unknown>;
  const metadata = value.metadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))) {
    invalid('metadata must be an object');
  }
  const merged = { ...(metadata as Record<string, unknown> | undefined), ...value };
  for (const reserved of ['supersedes', 'supersededBy', 'validFrom', 'validTo', 'lastReviewedAt']) {
    if (merged[reserved] !== undefined) {
      invalid(`${reserved} is reserved for supersede-memory`);
    }
  }
  const contentValue = value.content ?? value.text ?? (metadata as Record<string, unknown> | undefined)?.content;
  const content = validateString(contentValue, 'content', { nonempty: requireContent || contentValue !== undefined });
  if (requireContent && content === undefined) invalid('content is required');
  const memoryType = validateString(merged.memoryType, 'memoryType');
  if (typeof memoryType === 'string' && !MEMORY_TYPE_VALUES.some((item) => item.toLowerCase() === memoryType.toLowerCase())) {
    invalid(`memoryType must be one of: ${MEMORY_TYPE_VALUES.join(', ')}`);
  }
  const input = {
    content,
    summary: validateString(merged.summary, 'summary'),
    memoryType,
    importance: validateNumber(merged.importance, 'importance', 0, 10),
    tags: validateStringArray(merged.tags, 'tags'),
    people: validateStringArray(merged.people, 'people'),
    status: validateString(merged.status, 'status'),
    confidence: validateNumber(merged.confidence, 'confidence', 0, 1),
    source: validateString(merged.source, 'source', { nullable: true }),
    sourceConversation: validateString(merged.sourceConversation, 'sourceConversation', { nullable: true }),
    accessCount: validateNumber(merged.accessCount, 'accessCount', 0, Number.MAX_SAFE_INTEGER, true),
    decay: validateNumber(merged.decay, 'decay', 0, 1),
    version: validateNumber(merged.version, 'version', 1, Number.MAX_SAFE_INTEGER, true),
  };
  return Object.fromEntries(Object.entries(input).filter(([, item]) => item !== undefined)) as Parameters<MemoryService['storeMemory']>[1];
}

function allowLowImportance(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const value = (body as Record<string, unknown>).allowLowImportance;
  if (value !== undefined && typeof value !== 'boolean') invalid('allowLowImportance must be a boolean');
  return value === true;
}

export function createServer(options: ServerOptions = {}) {
  const service = options.service ?? memoryService;
  const docs = options.docsService ?? docsService;
  const embeddingRuntime = options.embeddingRuntime ?? getActiveEmbeddingRuntime;
  const embeddingStatus = options.embeddingStatus ?? getEmbeddingRuntimeStatus;
  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/', authMiddleware);

  // Management API used by the console.
  app.get('/api/topics', asyncRoute(async (_req, res) => {
    res.json(ok(await service.listTopics()));
  }));
  app.get('/api/embedding', asyncRoute(async (_req, res) => {
    res.json(ok(await embeddingRuntime()));
  }));
  app.get('/api/embedding/status', asyncRoute(async (_req, res) => {
    res.json(ok(embeddingStatus()));
  }));
  app.get('/api/status', asyncRoute(async (_req, res) => {
    res.json(ok({ configFingerprint: getRuntimeConfigFingerprint(), pid: process.pid }));
  }));
  app.post('/api/tools/:toolName', asyncRoute(async (req, res) => {
    res.json(ok(await invokeTool(req.params.toolName, req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {})));
  }));
  app.delete('/api/topics/:topic', asyncRoute(async (req, res) => {
    if (req.query.confirm !== req.params.topic) {
      res.status(400).json(fail('CONFIRM_REQUIRED', 'confirm must exactly match the topic name'));
      return;
    }
    const deleted = await service.deleteTopic(req.params.topic);
    res.status(deleted ? 200 : 404).json(deleted ? ok(null) : fail('NOT_FOUND', 'Topic not found'));
  }));
  app.get('/api/topics/:topic/memories', asyncRoute(async (req, res) => {
    const page = readPageQuery(req);
    const result = await service.listMemories(req.params.topic, {
      ...page, touch: false,
      status: readCsvQuery(req.query.status),
      tiers: readCsvQuery(req.query.tiers),
      createdAfter: req.query.createdAfter as string | undefined,
      createdBefore: req.query.createdBefore as string | undefined,
      updatedAfter: req.query.updatedAfter as string | undefined,
      updatedBefore: req.query.updatedBefore as string | undefined,
    });
    res.json(ok({ ...result, memories: result.memories.map(toMemoryDto) }));
  }));
  app.post('/api/topics/:topic/memories', asyncRoute(async (req, res) => {
    const memory = await service.storeMemory(req.params.topic, memoryInput(req.body, true), {
      allowLowImportance: allowLowImportance(req.body),
    });
    res.status(201).json(ok(toMemoryDto(memory)));
  }));
  app.post('/api/topics/:topic/search', asyncRoute(async (req, res) => {
    const query = validateString(req.body?.query, 'query', { nonempty: true });
    if (!query) invalid('query is required');
    const limit = req.body?.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer from 1 to 100');
    const rerank = validateBoolean(req.body?.rerank, 'rerank');
    const result = await service.searchMemories(req.params.topic, query, {
      limit, touch: false,
      ...(rerank === undefined ? {} : { rerank }),
      status: validateStringArray(req.body?.status, 'status'),
      tiers: validateStringArray(req.body?.tiers, 'tiers'),
      createdAfter: req.body?.createdAfter,
      createdBefore: req.body?.createdBefore,
      updatedAfter: req.body?.updatedAfter,
      updatedBefore: req.body?.updatedBefore,
    });
    res.json(ok({ ...result, memories: result.memories.map(toMemoryDto) }));
  }));
  app.post('/api/topics/:topic/migrate-schema', asyncRoute(async (req, res) => {
    res.json(ok(await service.migrateTopicSchema(req.params.topic)));
  }));
  app.post('/api/topics/:topic/reindex', asyncRoute(async (req, res) => {
    const mode = req.body?.mode;
    if (mode !== undefined && mode !== 'stale' && mode !== 'all') invalid('mode must be stale or all');
    const limit = req.body?.limit === undefined ? undefined : validateNumber(req.body.limit, 'limit', 1, 10000, true);
    const offset = req.body?.offset === undefined ? undefined : validateNumber(req.body.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, true);
    res.json(ok(await service.reindexTopic(req.params.topic, {
      mode,
      limit,
      offset,
    })));
  }));
  app.get('/api/topics/:topic/memories/:id', asyncRoute(async (req, res) => {
    const memory = await service.getMemory(req.params.topic, req.params.id, false);
    res.status(memory ? 200 : 404).json(memory ? ok(toMemoryDto(memory)) : fail('NOT_FOUND', 'Memory not found'));
  }));
  app.patch('/api/topics/:topic/memories/:id', asyncRoute(async (req, res) => {
    const memory = await service.updateMemory(req.params.topic, req.params.id, memoryInput(req.body, false));
    res.status(memory ? 200 : 404).json(memory ? ok(toMemoryDto(memory)) : fail('NOT_FOUND', 'Memory not found'));
  }));
  app.delete('/api/topics/:topic/memories/:id', asyncRoute(async (req, res) => {
    const deleted = await service.deleteMemory(req.params.topic, req.params.id);
    res.status(deleted ? 200 : 404).json(deleted ? ok(null) : fail('NOT_FOUND', 'Memory not found'));
  }));

  // Compatible API routes.
  app.get('/api/memory/tables', asyncRoute(async (_req, res) => {
    res.json(ok((await service.listTopics()).map((topic) => topic.topicKey)));
  }));
  app.get('/api/memory/table/:table', asyncRoute(async (req, res) => {
    const result = await service.listMemories(req.params.table, { limit: 1, touch: false });
    res.json(ok({ name: req.params.table, count: result.total, schema: ['id', 'text', 'metadata', 'createdAt', 'updatedAt'] }));
  }));
  app.get('/api/memory/table/:table/rows', asyncRoute(async (req, res) => {
    const result = await service.listMemories(req.params.table, {
      ...readPageQuery(req), touch: false,
      status: readCsvQuery(req.query.status),
      createdAfter: req.query.createdAfter as string | undefined,
      createdBefore: req.query.createdBefore as string | undefined,
      updatedAfter: req.query.updatedAfter as string | undefined,
      updatedBefore: req.query.updatedBefore as string | undefined,
    });
    res.json(ok(result.memories.map(toMemoryDto)));
  }));
  app.get('/api/memory/:table/:id', asyncRoute(async (req, res) => {
    const memory = await service.getMemory(req.params.table, req.params.id, false);
    res.status(memory ? 200 : 404).json(memory ? ok(toMemoryDto(memory)) : fail('NOT_FOUND', 'Memory not found'));
  }));
  app.post('/api/memory/search', asyncRoute(async (req, res) => {
    const table = validateString(req.body?.table, 'table', { nonempty: true });
    const query = validateString(req.body?.query, 'query', { nonempty: true });
    if (!table || !query) invalid('table and query are required');
    const limit = validateNumber(req.body?.limit ?? 10, 'limit', 1, 100, true) as number;
    const result = await service.searchMemories(table, query, {
      limit, touch: false,
      status: validateStringArray(req.body?.status, 'status'),
      createdAfter: req.body?.createdAfter,
      createdBefore: req.body?.createdBefore,
      updatedAfter: req.body?.updatedAfter,
      updatedBefore: req.body?.updatedBefore,
    });
    res.json(ok(result.memories.map((memory) => ({ ...toMemoryDto(memory), score: memory.hybridScore ?? memory.distance ?? 0 }))));
  }));
  app.post('/api/memory/upsert', asyncRoute(async (req, res) => {
    const table = validateString(req.body?.table, 'table', { nonempty: true });
    if (!table) invalid('table and text are required');
    const id = validateString(req.body?.id, 'id', { nonempty: true }) ?? undefined;
    const existing = id ? await service.getMemory(table, id, false) : null;
    if (existing && id) {
      const updated = await service.updateMemory(table, id, memoryInput(req.body, true));
      res.json(ok({ id: updated?.id ?? id }));
      return;
    }
    const created = await service.storeMemory(table, memoryInput(req.body, true), {
      allowLowImportance: allowLowImportance(req.body),
    });
    res.json(ok({ id: created.id }));
  }));
  app.post('/api/memory/batch', asyncRoute(async (req, res) => {
    const { table, items } = req.body ?? {};
    validateString(table, 'table', { nonempty: true });
    if (!Array.isArray(items) || items.length === 0) invalid('table and non-empty items array are required');
    const override = allowLowImportance(req.body);
    for (const item of items) {
      await service.storeMemory(table as string, memoryInput(item, true), {
        allowLowImportance: override,
      });
    }
    res.json(ok({ inserted: items.length }));
  }));
  app.patch('/api/memory/:table/:id', asyncRoute(async (req, res) => {
    const memory = await service.updateMemory(req.params.table, req.params.id, memoryInput(req.body, false));
    res.status(memory ? 200 : 404).json(memory ? ok(toMemoryDto(memory)) : fail('NOT_FOUND', 'Memory not found'));
  }));
  app.delete('/api/memory/:table/:id', asyncRoute(async (req, res) => {
    const deleted = await service.deleteMemory(req.params.table, req.params.id);
    res.status(deleted ? 200 : 404).json(deleted ? ok(null) : fail('NOT_FOUND', 'Memory not found'));
  }));
  app.delete('/api/memory/:table', asyncRoute(async (req, res) => {
    if (req.query.confirm !== 'true') {
      res.status(400).json(fail('CONFIRM_REQUIRED', 'Add ?confirm=true to confirm table deletion'));
      return;
    }
    const deleted = await service.deleteTopic(req.params.table);
    res.status(deleted ? 200 : 404).json(deleted ? ok(null) : fail('NOT_FOUND', 'Topic not found'));
  }));

  // Docs API.
  app.get('/api/docs/collections', asyncRoute(async (_req, res) => {
    res.json(ok(await docs.listDocCollections()));
  }));
  app.get('/api/docs/:topic/sources', asyncRoute(async (req, res) => {
    res.json(ok(await docs.listDocs(req.params.topic)));
  }));
  app.get('/api/docs/:topic/browse', asyncRoute(async (req, res) => {
    res.json(ok(await docs.browseDocs(req.params.topic)));
  }));
  app.post('/api/docs/:topic/search', asyncRoute(async (req, res) => {
    const query = validateString(req.body?.query, 'query', { nonempty: true });
    if (!query) invalid('query is required');
    const limit = req.body?.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer from 1 to 100');
    const source = validateString(req.body?.source, 'source', { nonempty: true }) ?? undefined;
    const siblings = validateNumber(req.body?.siblings, 'siblings', 0, 10, true);
    const full = validateBoolean(req.body?.full, 'full');
    const rerank = validateBoolean(req.body?.rerank, 'rerank');
    res.json(ok(await docs.searchDocs(req.params.topic, query, { limit, source, siblings, full, ...(rerank === undefined ? {} : { rerank }) })));
  }));
  app.post('/api/docs/:topic/index', asyncRoute(async (req, res) => {
    const paths = validateStringArray(req.body?.paths, 'paths');
    if (!paths || paths.length === 0) invalid('paths must be a non-empty array of strings');
    const replace = validateBoolean(req.body?.replace, 'replace') ?? false;
    res.json(ok(await docs.indexDocs(req.params.topic, paths, { replace })));
  }));
  app.post('/api/docs/:topic/index-content', asyncRoute(async (req, res) => {
    const content = validateString(req.body?.content, 'content', { nonempty: true });
    if (!content) invalid('content is required');
    const source = validateString(req.body?.source, 'source') ?? undefined;
    const title = validateString(req.body?.title, 'title') ?? undefined;
    const format = validateString(req.body?.format, 'format') ?? undefined;
    if (format && format !== 'text' && format !== 'html') invalid('format must be text or html');
    const replace = validateBoolean(req.body?.replace, 'replace') ?? false;
    res.json(ok(await docs.indexDocContent(req.params.topic, content, { source, title, format: format as 'text' | 'html' | undefined, replace })));
  }));
  app.delete('/api/docs/:topic/source', asyncRoute(async (req, res) => {
    const source = validateString(req.body?.source, 'source', { nonempty: true });
    if (!source) invalid('source is required');
    res.json(ok(await docs.deleteDocSource(req.params.topic, source)));
  }));
  app.delete('/api/docs/:topic', asyncRoute(async (req, res) => {
    if (req.query.confirm !== req.params.topic) {
      res.status(400).json(fail('CONFIRM_REQUIRED', 'confirm must exactly match the topic name'));
      return;
    }
    res.json(ok(await docs.deleteDocs(req.params.topic)));
  }));

  app.use('/api', (_req, res) => res.status(404).json(fail('NOT_FOUND', 'API route not found')));

  if (!options.apiOnly) {
    const webRoot = options.webRoot ?? path.resolve(__dirname, '../../web/dist');
    app.use(express.static(webRoot));
    app.get('*', (_req, res) => res.sendFile(path.join(webRoot, 'index.html')));
  }

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = error instanceof Error ? error.message : String(error);
    const status = typeof error === 'object' && error && 'status' in error ? Number((error as { status?: unknown }).status) : 0;
    const code = typeof error === 'object' && error && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
    const details = typeof error === 'object' && error && 'details' in error && (error as { details?: unknown }).details && typeof (error as { details?: unknown }).details === 'object'
      ? (error as { details: Record<string, unknown> }).details
      : undefined;
    const validation = status === 400 || /required|must |invalid|importance|one of|empty|finite number|unexpected token/i.test(message);
    const schemaMigration = /requires schema migration/i.test(message);
    const memoryNotFound = code === 'memory_not_found';
    const lifecycleConflict = code === 'invalid_supersede' || code === 'memory_already_superseded';
    res.status(memoryNotFound ? 404 : lifecycleConflict ? 409 : validation ? 400 : schemaMigration ? 409 : 500).json(
      fail(code ?? (validation ? 'INVALID_INPUT' : schemaMigration ? 'SCHEMA_MIGRATION_REQUIRED' : 'INTERNAL_ERROR'), message, details)
    );
  });
  return app;
}

export function validateServeOptions(options: ServeOptions) {
  const port = options.port ?? 3456;
  const uiPort = options.uiPort ?? 5173;
  const host = options.host ?? '127.0.0.1';
  for (const [name, value] of [['port', port], ['ui-port', uiPort]] as const) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error(`${name} must be an integer from 1 to 65535`);
  }
  if (!host.trim()) throw new Error('host must not be empty');
  if (options.dev && options.apiOnly) throw new Error('--dev and --api-only cannot be used together');
  if (!options.dev && options.uiPort !== undefined) throw new Error('--ui-port requires --dev');
  if (options.dev && port === uiPort) throw new Error('--port and --ui-port must be different');
  return { port, uiPort, host };
}

export function formatHttpUrl(host: string, port: number, suffix = '') {
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${urlHost}:${port}${suffix}`;
}

function listen(app: express.Express, port: number, host: string) {
  return new Promise<http.Server>((resolve, reject) => {
    const server = app.listen(port, host);
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

function closeHttp(server: http.Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

function isLoopback(host: string) {
  return host === 'localhost' || host === '::1' || host.startsWith('127.');
}

export async function startServer(options: number | ServeOptions = {}) {
  const serveOptions = typeof options === 'number' ? { port: options, apiOnly: true } : options;
  const { port, uiPort, host } = validateServeOptions(serveOptions);
  const webRoot = serveOptions.webRoot ?? path.resolve(__dirname, '../../web/dist');
  if (!serveOptions.dev && !serveOptions.apiOnly && !fs.existsSync(path.join(webRoot, 'index.html'))) {
    throw new Error(`Web assets not found at ${webRoot}. Run "npm run build" or use --api-only.`);
  }
  if (!isLoopback(host) && !process.env.MEMORY_API_KEY) {
    console.error('warning: serving on a non-loopback host without MEMORY_API_KEY');
  }

  const apiServer = await listen(createServer({ ...serveOptions, apiOnly: serveOptions.dev || serveOptions.apiOnly, webRoot }), port, host);
  let vite: ViteServer | undefined;
  try {
    if (serveOptions.dev) {
      const dynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<typeof import('vite')>;
      const viteModule = await dynamicImport('vite');
      vite = await viteModule.createServer({
        root: path.resolve(__dirname, '../../web'),
        server: { host, port: uiPort, strictPort: true, proxy: { '/api': formatHttpUrl(host, port) } },
      }) as ViteServer;
      await vite.listen();
    }
  } catch (error) {
    await closeHttp(apiServer);
    throw error;
  }

  const auth = process.env.MEMORY_API_KEY ? 'enabled' : 'disabled';
  const mode = serveOptions.dev ? 'development' : serveOptions.apiOnly ? 'api-only' : 'production';
  await writeDaemonMetadata({
    pid: process.pid,
    apiUrl: formatHttpUrl(host, port, '/api'),
    uiUrl: serveOptions.apiOnly ? null : formatHttpUrl(host, serveOptions.dev ? uiPort : port),
    configFingerprint: getRuntimeConfigFingerprint(),
    startedAt: new Date().toISOString(),
  });
  console.error(`cli-memory ${mode} (auth ${auth})`);
  console.error(`API: ${formatHttpUrl(host, port, '/api')}`);
  if (!serveOptions.apiOnly) console.error(`UI: ${formatHttpUrl(host, serveOptions.dev ? uiPort : port)}`);

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await Promise.all([closeHttp(apiServer), vite?.close()]);
    await clearDaemonMetadata(process.pid);
  };
  const onSignal = () => { void close(); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  apiServer.once('error', () => { void close(); });
  apiServer.once('close', () => { void close(); });
  vite?.httpServer?.once('error', () => { void close(); });
  vite?.httpServer?.once('close', () => { void close(); });
  return { apiServer, vite, close, apiUrl: formatHttpUrl(host, port, '/api'), uiUrl: serveOptions.apiOnly ? null : formatHttpUrl(host, serveOptions.dev ? uiPort : port) };
}
