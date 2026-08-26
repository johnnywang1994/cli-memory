import { EMBEDDING_BACKEND, EMBEDDING_MODEL } from './config';

export type EmbeddingRuntimeStatus = {
  state: 'idle' | 'loading' | 'ready' | 'error';
  backend: 'transformers' | 'ollama';
  embeddingModel: string;
  phase: string;
  message: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
  updatedAt: string;
  error?: string;
};

let currentStatus: EmbeddingRuntimeStatus = {
  state: 'idle',
  backend: EMBEDDING_BACKEND,
  embeddingModel: EMBEDDING_MODEL,
  phase: 'idle',
  message: 'Embedding runtime has not started loading yet.',
  updatedAt: new Date().toISOString(),
};

export function getEmbeddingRuntimeStatus(): EmbeddingRuntimeStatus {
  return currentStatus;
}

export function setEmbeddingRuntimeStatus(update: Partial<EmbeddingRuntimeStatus> & Pick<EmbeddingRuntimeStatus, 'state' | 'phase' | 'message'>): void {
  currentStatus = {
    ...currentStatus,
    ...update,
    updatedAt: new Date().toISOString(),
  };
}
