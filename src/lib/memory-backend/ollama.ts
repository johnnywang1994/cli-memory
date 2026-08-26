import { Ollama } from 'ollama';
import { OLLAMA_BASE_URL, OLLAMA_MODEL } from './config';

export const ollamaClient = new Ollama({ host: OLLAMA_BASE_URL });

export async function embedWithOllama(text: string): Promise<number[]> {
  let modernStatus = 'n/a';
  let modernBody = 'n/a';
  try {
    const modern = await ollamaClient.embed({ model: OLLAMA_MODEL, input: text });
    const embedding = modern.embeddings?.[0];
    if (embedding && embedding.length > 0) {
      return embedding;
    }
  } catch (error) {
    ({ status: modernStatus, body: modernBody } = describeOllamaError(error));
  }

  try {
    const legacy = await ollamaClient.embeddings({ model: OLLAMA_MODEL, prompt: text });
    if (legacy.embedding && legacy.embedding.length > 0) {
      return legacy.embedding;
    }
    throw new Error(`Ollama returned an empty embedding for model ${OLLAMA_MODEL}`);
  } catch (error) {
    const { status: legacyStatus, body: legacyBody } = describeOllamaError(error);
    throw new Error(
      `Ollama embedding request failed. model=${OLLAMA_MODEL}, baseUrl=${OLLAMA_BASE_URL}, ` +
      `embedStatus=${modernStatus}, embedBody=${modernBody}, legacyStatus=${legacyStatus}, legacyBody=${legacyBody}`
    );
  }
}

export async function embed(text: string): Promise<number[]> {
  return embedWithOllama(text);
}

export function describeOllamaError(error: unknown): { status: string; body: string } {
  const status = error && typeof error === 'object' && 'status_code' in error
    ? String((error as { status_code: unknown }).status_code)
    : 'n/a';
  const body = error instanceof Error ? error.message : String(error ?? 'n/a');
  return { status, body: body || 'n/a' };
}
