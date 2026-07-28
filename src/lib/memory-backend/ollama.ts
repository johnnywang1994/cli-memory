import { OLLAMA_BASE_URL, OLLAMA_MODEL } from './config';

export async function embed(text: string): Promise<number[]> {
  const embedUrl = `${OLLAMA_BASE_URL}/api/embed`;
  const legacyUrl = `${OLLAMA_BASE_URL}/api/embeddings`;

  const modernResponse = await fetch(embedUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, input: text }),
  });

  if (modernResponse.ok) {
    const data = await modernResponse.json() as { embeddings?: number[][] };
    const embedding = data.embeddings?.[0];
    if (embedding && embedding.length > 0) {
      return embedding;
    }
  }

  const legacyResponse = await fetch(legacyUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, prompt: text }),
  });

  if (!legacyResponse.ok) {
    const modernText = modernResponse.ok ? '' : await modernResponse.text();
    const legacyText = await legacyResponse.text();
    throw new Error(
      `Ollama embedding request failed. model=${OLLAMA_MODEL}, baseUrl=${OLLAMA_BASE_URL}, ` +
      `embedStatus=${modernResponse.status}, embedBody=${modernText || 'n/a'}, legacyStatus=${legacyResponse.status}, legacyBody=${legacyText || 'n/a'}`
    );
  }

  const legacyData = await legacyResponse.json() as { embedding?: number[] };
  if (!legacyData.embedding || legacyData.embedding.length === 0) {
    throw new Error(`Ollama returned an empty embedding for model ${OLLAMA_MODEL}`);
  }

  return legacyData.embedding;
}
