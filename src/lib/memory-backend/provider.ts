import { EMBEDDING_BACKEND, type EmbeddingBackend } from './config';
import { createOllamaEmbeddingProvider } from './providers/ollama-provider';
import { createTransformersEmbeddingProvider } from './providers/transformers-provider';

export type ActiveEmbeddingInfo = {
  backend: EmbeddingBackend;
  embeddingModel: string;
  embeddingVersion: string;
};

export type EmbeddingProvider = {
  embed(text: string): Promise<number[]>;
  getActiveEmbeddingInfo(): Promise<ActiveEmbeddingInfo>;
  getActiveEmbeddingDimension(): Promise<number>;
};

let providerPromise: Promise<EmbeddingProvider> | null = null;

export function getEmbeddingProvider(): Promise<EmbeddingProvider> {
  if (!providerPromise) {
    providerPromise = EMBEDDING_BACKEND === 'ollama'
      ? createOllamaEmbeddingProvider()
      : createTransformersEmbeddingProvider();
  }
  return providerPromise;
}
