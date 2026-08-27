import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { DB_URI, DOCS_CHUNK_OVERLAP, DOCS_CHUNK_SIZE, DOCS_DB_URI, EMBEDDING_BACKEND, EMBEDDING_CACHE_DIR, EMBEDDING_INACTIVITY_TIMEOUT_MS, EMBEDDING_MODEL, EMBEDDING_MODEL_REVISION, OLLAMA_BASE_URL } from './memory-backend/config';

export type DaemonMetadata = {
  pid: number;
  apiUrl: string;
  uiUrl: string | null;
  configFingerprint: string;
  startedAt: string;
};

export function getDaemonMetadataPath() {
  return path.join(os.homedir(), '.cache', 'cli-memory', 'daemon.json');
}

export function getRuntimeConfigFingerprint() {
  return createHash('sha256').update(JSON.stringify({
    memoryDb: DB_URI,
    docsDb: DOCS_DB_URI,
    docsChunkSize: DOCS_CHUNK_SIZE,
    docsChunkOverlap: DOCS_CHUNK_OVERLAP,
    embeddingBackend: EMBEDDING_BACKEND,
    embeddingModel: EMBEDDING_MODEL,
    embeddingRevision: EMBEDDING_MODEL_REVISION ?? null,
    embeddingCacheDir: EMBEDDING_CACHE_DIR,
    embeddingInactivityTimeoutMs: EMBEDDING_INACTIVITY_TIMEOUT_MS,
    ollamaBaseUrl: OLLAMA_BASE_URL,
  })).digest('hex');
}

export async function writeDaemonMetadata(metadata: DaemonMetadata) {
  const filePath = getDaemonMetadataPath();
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  await fs.promises.writeFile(filePath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf-8');
}

export async function clearDaemonMetadata(expectedPid?: number) {
  const filePath = getDaemonMetadataPath();
  try {
    const existing = await readDaemonMetadata();
    if (expectedPid !== undefined && existing?.pid !== expectedPid) {
      return;
    }
    await fs.promises.unlink(filePath);
  } catch {}
}

export async function readDaemonMetadata(): Promise<DaemonMetadata | null> {
  try {
    const value = JSON.parse(await fs.promises.readFile(getDaemonMetadataPath(), 'utf-8')) as DaemonMetadata;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

export async function getUsableDaemonMetadata(): Promise<DaemonMetadata | null> {
  const explicitUrl = process.env.CLI_MEMORY_DAEMON_URL?.trim();
  if (explicitUrl) {
    const metadata = {
      pid: 0,
      apiUrl: explicitUrl.replace(/\/$/, ''),
      uiUrl: null,
      configFingerprint: getRuntimeConfigFingerprint(),
      startedAt: new Date().toISOString(),
    } satisfies DaemonMetadata;
    try {
      const healthUrl = metadata.apiUrl.replace(/\/api\/?$/, '/health');
      const response = await fetch(healthUrl, { signal: AbortSignal.timeout(750) });
      if (!response.ok) return null;
      return metadata;
    } catch {
      return null;
    }
  }
  const metadata = await readDaemonMetadata();
  if (!metadata) return null;
  if (metadata.configFingerprint !== getRuntimeConfigFingerprint()) return null;
  try {
    const healthUrl = metadata.apiUrl.replace(/\/api\/?$/, '/health');
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(750) });
    if (!response.ok) return null;
    return metadata;
  } catch {
    return null;
  }
}

export async function invokeDaemonTool(metadata: DaemonMetadata, toolName: string, payload: Record<string, unknown>) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (process.env.MEMORY_API_KEY?.trim()) {
    headers.authorization = `Bearer ${process.env.MEMORY_API_KEY.trim()}`;
  }
  const response = await fetch(`${metadata.apiUrl.replace(/\/$/, '')}/tools/${encodeURIComponent(toolName)}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => null) as { success?: boolean; data?: unknown; error?: { message?: string } } | null;
  if (!response.ok || !body?.success) {
    throw new Error(body?.error?.message ?? `Daemon request failed (${response.status})`);
  }
  return body.data;
}

export async function startDaemon(scriptPath: string, options: { port?: number; host?: string; dev?: boolean; uiPort?: number; apiOnly?: boolean }) {
  const args = [scriptPath, 'serve'];
  if (options.port) args.push('--port', String(options.port));
  if (options.host) args.push('--host', options.host);
  if (options.dev) args.push('--dev');
  if (options.uiPort) args.push('--ui-port', String(options.uiPort));
  if (options.apiOnly) args.push('--api-only');
  const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore' });
  child.unref();

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const metadata = await getUsableDaemonMetadata();
    if (metadata) return metadata;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Timed out waiting for daemon startup');
}

export async function stopDaemon() {
  const metadata = await readDaemonMetadata();
  if (!metadata) return { stopped: false, reason: 'not-running' };
  try {
    process.kill(metadata.pid, 'SIGTERM');
  } catch {
    await clearDaemonMetadata(metadata.pid);
    return { stopped: false, reason: 'missing-process' };
  }

  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!(await readDaemonMetadata())) {
      return { stopped: true, pid: metadata.pid };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { stopped: true, pid: metadata.pid, warning: 'metadata-persisted' };
}
