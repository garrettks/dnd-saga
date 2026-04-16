// Embedding provider abstraction
// Selected by EMBEDDING_PROVIDER env var:
//   ollama  — local dev / LAN mode (Ollama HTTP API, no AWS dependency)
//   bedrock — production AWS (Amazon Titan Embed Text v2)
//
// Both providers produce EMBEDDING_DIMENSIONS-dimensional vectors (default 1024).
// Use mxbai-embed-large with Ollama to match Titan's 1024-dim output.

export interface EmbeddingProvider {
  embed(text: string): Promise<number[]>;
  readonly dimensions: number;
}

// ---------------------------------------------------------------------------
// Ollama provider
// ---------------------------------------------------------------------------

class OllamaProvider implements EmbeddingProvider {
  readonly dimensions: number;
  private baseUrl: string;
  private model: string;

  constructor() {
    this.baseUrl = process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
    this.model = process.env.EMBEDDING_MODEL ?? 'mxbai-embed-large';
    this.dimensions = parseInt(process.env.EMBEDDING_DIMENSIONS ?? '1024', 10);
  }

  async embed(text: string): Promise<number[]> {
    const res = await fetch(`${this.baseUrl}/api/embeddings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, prompt: text }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Ollama embedding failed (${res.status}): ${body}`);
    }

    const data = await res.json() as { embedding: number[] };
    return data.embedding;
  }
}

// ---------------------------------------------------------------------------
// Bedrock provider (Amazon Titan Embed Text v2)
// ---------------------------------------------------------------------------

class BedrockProvider implements EmbeddingProvider {
  readonly dimensions: number;
  private modelId: string;

  constructor() {
    this.dimensions = parseInt(process.env.EMBEDDING_DIMENSIONS ?? '1024', 10);
    this.modelId = process.env.EMBEDDING_MODEL ?? 'amazon.titan-embed-text-v2:0';
  }

  async embed(text: string): Promise<number[]> {
    const { BedrockRuntimeClient, InvokeModelCommand } = await import('@aws-sdk/client-bedrock-runtime');

    const client = new BedrockRuntimeClient({
      region: process.env.AWS_REGION ?? 'us-east-1',
    });

    const command = new InvokeModelCommand({
      modelId: this.modelId,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({
        inputText: text,
        dimensions: this.dimensions,
        normalize: true,
      }),
    });

    const response = await client.send(command);
    const body = JSON.parse(new TextDecoder().decode(response.body)) as { embedding: number[] };
    return body.embedding;
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

let _provider: EmbeddingProvider | null = null;

export function createEmbeddingProvider(): EmbeddingProvider {
  if (_provider) return _provider;

  const mode = process.env.EMBEDDING_PROVIDER ?? (process.env.DEPLOY_TARGET === 'local' ? 'ollama' : 'bedrock');
  _provider = mode === 'ollama' ? new OllamaProvider() : new BedrockProvider();
  return _provider;
}
