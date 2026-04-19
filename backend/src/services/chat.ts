// Chat provider abstraction
// Selected by CHAT_PROVIDER env var:
//   ollama     — local dev / LAN mode (Ollama HTTP API, no API key needed)
//   anthropic  — production (Claude via Anthropic API)
//
// Both providers stream tokens via an onChunk callback.

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatCallOptions {
  // Free-form label used when logging provider stats (prompt/eval counts,
  // latency). Lets us distinguish advisor vs. dm-query in the logs.
  label?: string;
}

export interface ChatProvider {
  chat(
    messages: ChatMessage[],
    onChunk: (text: string) => void,
    opts?: ChatCallOptions
  ): Promise<void>;
}

export class ChatProviderError extends Error {
  constructor(
    public code: 'ollama_insufficient_memory' | 'ollama_upstream_error',
    public statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'ChatProviderError';
  }
}

// ---------------------------------------------------------------------------
// Ollama provider
// ---------------------------------------------------------------------------

class OllamaChatProvider implements ChatProvider {
  private baseUrl: string;
  private model: string;
  private fallbackModel: string | null;
  private keepAlive: string;
  private numCtx: number;
  private numPredict: number;

  constructor() {
    this.baseUrl = process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434';
    this.model = process.env.CHAT_MODEL ?? 'llama3.1:8b';
    this.fallbackModel = process.env.CHAT_FALLBACK_MODEL?.trim() || null;
    // Pin the model in memory so the next prompt doesn't pay the
    // load-from-disk cost (Ollama evicts after 5 min by default).
    this.keepAlive = process.env.OLLAMA_KEEP_ALIVE ?? '30m';
    // Ollama's default context window is 2048 tokens, which silently
    // truncates our campaign context. Bump it to match our prompt budget.
    this.numCtx = parseInt(process.env.OLLAMA_NUM_CTX ?? '8192', 10);
    // Cap generated tokens so a runaway model can't hang the request.
    this.numPredict = parseInt(process.env.OLLAMA_NUM_PREDICT ?? '512', 10);
  }

  async chat(
    messages: ChatMessage[],
    onChunk: (text: string) => void,
    opts?: ChatCallOptions
  ): Promise<void> {
    try {
      await this.streamChat(this.model, messages, onChunk, opts);
      return;
    } catch (err) {
      if (
        err instanceof ChatProviderError &&
        err.code === 'ollama_insufficient_memory' &&
        this.fallbackModel &&
        this.fallbackModel !== this.model
      ) {
        await this.streamChat(this.fallbackModel, messages, onChunk, opts);
        return;
      }
      throw err;
    }
  }

  private async streamChat(
    model: string,
    messages: ChatMessage[],
    onChunk: (text: string) => void,
    opts?: ChatCallOptions
  ): Promise<void> {
    const requestStart = Date.now();
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        keep_alive: this.keepAlive,
        options: {
          num_ctx: this.numCtx,
          num_predict: this.numPredict,
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      let errorMessage = body;
      try {
        const parsed = JSON.parse(body) as { error?: string };
        if (parsed.error) errorMessage = parsed.error;
      } catch {
        // Non-JSON response body.
      }

      if (/requires more system memory/i.test(errorMessage)) {
        throw new ChatProviderError(
          'ollama_insufficient_memory',
          503,
          `Ollama model "${model}" exceeds available system memory. Configure CHAT_MODEL to a smaller model (for example "llama3.1:8b").`
        );
      }

      throw new ChatProviderError(
        'ollama_upstream_error',
        502,
        `Ollama chat failed (${res.status}): ${errorMessage}`
      );
    }

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let firstChunkAt: number | null = null;
    let finalStats: OllamaFinalStats | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const lines = decoder.decode(value, { stream: true }).split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const data = JSON.parse(line) as OllamaStreamEvent;
          if (data.message?.content) {
            if (firstChunkAt === null) firstChunkAt = Date.now();
            onChunk(data.message.content);
          }
          if (data.done) finalStats = data;
        } catch {
          // partial JSON line — skip
        }
      }
    }

    if (finalStats && process.env.OLLAMA_LOG_TIMINGS !== '0') {
      const nsToMs = (n: number | undefined) => (n ? Math.round(n / 1e6) : 0);
      const promptTokens = finalStats.prompt_eval_count ?? 0;
      const genTokens = finalStats.eval_count ?? 0;
      const promptMs = nsToMs(finalStats.prompt_eval_duration);
      const genMs = nsToMs(finalStats.eval_duration);
      const loadMs = nsToMs(finalStats.load_duration);
      const totalMs = Date.now() - requestStart;
      const ttftMs = firstChunkAt ? firstChunkAt - requestStart : totalMs;
      const tokPerSec = genMs > 0 ? ((genTokens / genMs) * 1000).toFixed(1) : 'n/a';
      const labelTag = opts?.label ? ` label=${opts.label}` : '';
      console.log(
        `[ollama]${labelTag} model=${model} total=${totalMs}ms ttft=${ttftMs}ms ` +
          `load=${loadMs}ms ` +
          `prompt=${promptTokens}tok/${promptMs}ms ` +
          `gen=${genTokens}tok/${genMs}ms (${tokPerSec} tok/s)`
      );
    }
  }
}

interface OllamaFinalStats {
  done?: boolean;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
}

interface OllamaStreamEvent extends OllamaFinalStats {
  message?: { content?: string };
}

// ---------------------------------------------------------------------------
// Anthropic provider (Claude)
// ---------------------------------------------------------------------------

// Dynamic import once at module load so per-request calls don't pay the
// import cost (~tens of ms) and the SDK's internal state is reused.
type AnthropicModule = typeof import('@anthropic-ai/sdk');
type AnthropicClient = InstanceType<AnthropicModule['default']>;
let anthropicModulePromise: Promise<AnthropicModule> | null = null;
let anthropicClient: AnthropicClient | null = null;

async function getAnthropicClient(): Promise<AnthropicClient> {
  if (anthropicClient) return anthropicClient;
  if (!anthropicModulePromise) {
    anthropicModulePromise = import('@anthropic-ai/sdk');
  }
  const { default: Anthropic } = await anthropicModulePromise;
  anthropicClient = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return anthropicClient;
}

class AnthropicChatProvider implements ChatProvider {
  private model: string;

  constructor() {
    this.model = process.env.CHAT_MODEL ?? 'claude-sonnet-4-6';
  }

  async chat(
    messages: ChatMessage[],
    onChunk: (text: string) => void,
    opts?: ChatCallOptions
  ): Promise<void> {
    const client = await getAnthropicClient();

    const systemMsg = messages.find(m => m.role === 'system');
    const chatMessages = messages
      .filter(m => m.role !== 'system')
      .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const requestStart = Date.now();
    let firstChunkAt: number | null = null;

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: 1024,
      ...(systemMsg ? { system: systemMsg.content } : {}),
      messages: chatMessages,
    });

    for await (const event of stream) {
      if (
        event.type === 'content_block_delta' &&
        event.delta.type === 'text_delta'
      ) {
        if (firstChunkAt === null) firstChunkAt = Date.now();
        onChunk(event.delta.text);
      }
    }

    // Log usage + timing once the stream fully resolves. Matches the
    // shape of the Ollama log so both providers are greppable from the
    // same prefix. Disable by setting ANTHROPIC_LOG_TIMINGS=0.
    if (process.env.ANTHROPIC_LOG_TIMINGS !== '0') {
      try {
        const finalMsg = await stream.finalMessage();
        const totalMs = Date.now() - requestStart;
        const ttftMs = firstChunkAt ? firstChunkAt - requestStart : totalMs;
        const promptTokens = finalMsg.usage?.input_tokens ?? 0;
        const genTokens = finalMsg.usage?.output_tokens ?? 0;
        const labelTag = opts?.label ? ` label=${opts.label}` : '';
        console.log(
          `[anthropic]${labelTag} model=${this.model} total=${totalMs}ms ttft=${ttftMs}ms ` +
            `prompt=${promptTokens}tok gen=${genTokens}tok`
        );
      } catch (err) {
        // Never let logging break the response — the stream already
        // delivered tokens to the caller.
        console.warn('[anthropic] usage logging failed:', err);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

let _provider: ChatProvider | null = null;

export function createChatProvider(): ChatProvider {
  if (_provider) return _provider;

  const mode = process.env.CHAT_PROVIDER ?? (process.env.DEPLOY_TARGET === 'local' ? 'ollama' : 'anthropic');
  _provider = mode === 'ollama' ? new OllamaChatProvider() : new AnthropicChatProvider();
  return _provider;
}
