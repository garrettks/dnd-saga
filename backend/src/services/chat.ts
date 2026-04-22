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
  label?: string;
  maxOutputTokens?: number;
  numCtx?: number;
  // Enable Anthropic extended thinking. Value = token budget for reasoning.
  // Only effective on claude-sonnet-* and claude-opus-* models.
  thinkingBudget?: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ExtractOptions {
  label?: string;
  maxOutputTokens?: number;
  numCtx?: number;
}

export interface ChatProvider {
  chat(
    messages: ChatMessage[],
    onChunk: (text: string) => void,
    opts?: ChatCallOptions
  ): Promise<void>;

  extractWithTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    opts?: ExtractOptions
  ): Promise<{ toolCalls: ToolCall[]; assistantText: string }>;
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
  private numGpu: number;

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
    this.numPredict = parseInt(process.env.OLLAMA_NUM_PREDICT ?? '1500', 10);
    // GPU layers to offload. -1 = all layers (maximum Metal/CUDA offloading).
    // On Apple Silicon the whole model fits in unified memory, so -1 is ideal.
    this.numGpu = parseInt(process.env.OLLAMA_NUM_GPU ?? '-1', 10);
  }

  async chat(
    messages: ChatMessage[],
    onChunk: (text: string) => void,
    opts?: ChatCallOptions
  ): Promise<void> {
    if (process.env.LLM_DEBUG === '1') {
      const tag = opts?.label ? `[llm:${opts.label}]` : '[llm:chat]';
      console.log(`\n${'='.repeat(60)}`);
      console.log(`${tag} INPUT MESSAGES (${messages.length}):`);
      for (const m of messages) {
        const preview = m.content.length > 500 ? m.content.slice(0, 500) + `… [+${m.content.length - 500} chars]` : m.content;
        console.log(`  [${m.role.toUpperCase()}] ${preview}`);
      }
      console.log(`${'='.repeat(60)}`);
    }
    let fullOutput = '';
    const wrappedOnChunk = process.env.LLM_DEBUG === '1'
      ? (chunk: string) => { fullOutput += chunk; onChunk(chunk); }
      : onChunk;
    try {
      await this.streamChat(this.model, messages, wrappedOnChunk, opts);
    } catch (err) {
      if (
        err instanceof ChatProviderError &&
        err.code === 'ollama_insufficient_memory' &&
        this.fallbackModel &&
        this.fallbackModel !== this.model
      ) {
        await this.streamChat(this.fallbackModel, messages, wrappedOnChunk, opts);
      } else {
        throw err;
      }
    }
    if (process.env.LLM_DEBUG === '1') {
      const tag = opts?.label ? `[llm:${opts.label}]` : '[llm:chat]';
      console.log(`\n${tag} OUTPUT:`);
      console.log(`  ${fullOutput}`);
      console.log(`${'='.repeat(60)}\n`);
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
          num_ctx: opts?.numCtx ?? this.numCtx,
          num_predict: opts?.maxOutputTokens ?? this.numPredict,
          num_gpu: this.numGpu,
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

  async extractWithTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    opts?: ExtractOptions
  ): Promise<{ toolCalls: ToolCall[]; assistantText: string }> {
    if (process.env.LLM_DEBUG === '1') {
      const tag = opts?.label ? `[llm:${opts.label}]` : '[llm:extract]';
      console.log(`\n${'='.repeat(60)}`);
      console.log(`${tag} INPUT MESSAGES (${messages.length}):`);
      for (const m of messages) {
        const preview = m.content.length > 500 ? m.content.slice(0, 500) + `… [+${m.content.length - 500} chars]` : m.content;
        console.log(`  [${m.role.toUpperCase()}] ${preview}`);
      }
      console.log(`${tag} TOOLS OFFERED: ${tools.map(t => t.name).join(', ')}`);
      console.log(`${'='.repeat(60)}`);
    }
    const requestStart = Date.now();
    const res = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.model,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        tools: tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.parameters },
        })),
        stream: false,
        keep_alive: this.keepAlive,
        options: {
          num_ctx: opts?.numCtx ?? 8192,
          num_predict: opts?.maxOutputTokens ?? 2048,
          num_gpu: this.numGpu,
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new ChatProviderError('ollama_upstream_error', 502, `Ollama tool extract failed (${res.status}): ${body}`);
    }

    const data = await res.json() as {
      message?: {
        content?: string;
        tool_calls?: Array<{ function: { name: string; arguments: unknown } }>;
      };
    };

    const message = data.message ?? {};
    const assistantText = message.content ?? '';
    const rawCalls = message.tool_calls ?? [];

    const toolCalls: ToolCall[] = rawCalls.map((tc) => {
      let args: Record<string, unknown>;
      if (typeof tc.function.arguments === 'string') {
        try { args = JSON.parse(tc.function.arguments) as Record<string, unknown>; } catch { args = {}; }
      } else {
        args = (tc.function.arguments as Record<string, unknown>) ?? {};
      }
      return { name: tc.function.name, arguments: args };
    });

    if (process.env.OLLAMA_LOG_TIMINGS !== '0') {
      const labelTag = opts?.label ? ` label=${opts.label}` : '';
      console.log(`[ollama]${labelTag} model=${this.model} total=${Date.now() - requestStart}ms tools=${toolCalls.length}`);
    }

    if (process.env.LLM_DEBUG === '1') {
      const tag = opts?.label ? `[llm:${opts.label}]` : '[llm:extract]';
      console.log(`\n${tag} OUTPUT:`);
      if (assistantText) console.log(`  TEXT: ${assistantText}`);
      if (toolCalls.length === 0) {
        console.log(`  TOOL CALLS: (none)`);
      } else {
        for (const tc of toolCalls) {
          console.log(`  TOOL CALL: ${tc.name}`);
          console.log(`    ARGS: ${JSON.stringify(tc.arguments, null, 2).replace(/\n/g, '\n    ')}`);
        }
      }
      console.log(`${'='.repeat(60)}\n`);
    }

    return { toolCalls, assistantText };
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
  private toolModel: string;

  constructor() {
    this.model = process.env.CHAT_MODEL ?? 'claude-sonnet-4-6';
    // Separate fast model for structured tool-calling extraction.
    // Haiku 4.5 is ~10x cheaper and ~3x faster than Sonnet for this task.
    this.toolModel = process.env.TOOL_MODEL ?? 'claude-haiku-4-5-20251001';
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

    const defaultMax = parseInt(process.env.ANTHROPIC_MAX_TOKENS ?? '1024', 10) || 1024;

    // When thinking is enabled max_tokens must exceed the thinking budget.
    const thinkingBudget = opts?.thinkingBudget;
    const responseTokens = Math.max(256, opts?.maxOutputTokens ?? defaultMax);
    const maxTokens = thinkingBudget
      ? Math.min(16000, thinkingBudget + responseTokens)
      : Math.min(8192, responseTokens);

    const stream = client.messages.stream({
      model: this.model,
      max_tokens: maxTokens,
      ...(thinkingBudget
        ? { thinking: { type: 'enabled' as const, budget_tokens: thinkingBudget } }
        : {}),
      ...(systemMsg
        ? {
            system: [
              {
                type: 'text' as const,
                text: systemMsg.content,
                cache_control: { type: 'ephemeral' as const },
              },
            ],
          }
        : {}),
      messages: chatMessages,
    });

    let thinkingLog = '';
    for await (const event of stream) {
      if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') {
          if (firstChunkAt === null) firstChunkAt = Date.now();
          onChunk(event.delta.text);
        } else if (
          process.env.LLM_DEBUG === '1' &&
          (event.delta as { type: string; thinking?: string }).type === 'thinking_delta'
        ) {
          thinkingLog += (event.delta as { type: string; thinking?: string }).thinking ?? '';
        }
      }
    }

    if (process.env.LLM_DEBUG === '1' && thinkingLog) {
      const tag = opts?.label ? `[llm:${opts.label}]` : '[llm:chat]';
      console.log(`\n${tag} THINKING:\n  ${thinkingLog.slice(0, 2000).replace(/\n/g, '\n  ')}${thinkingLog.length > 2000 ? `\n  … [+${thinkingLog.length - 2000} chars]` : ''}`);
    }

    if (process.env.ANTHROPIC_LOG_TIMINGS !== '0') {
      try {
        const finalMsg = await stream.finalMessage();
        const totalMs = Date.now() - requestStart;
        const ttftMs = firstChunkAt ? firstChunkAt - requestStart : totalMs;
        const promptTokens = finalMsg.usage?.input_tokens ?? 0;
        const genTokens = finalMsg.usage?.output_tokens ?? 0;
        const thinkingTokens = (finalMsg.usage as unknown as Record<string, unknown>)?.cache_creation_input_tokens ?? 0;
        const labelTag = opts?.label ? ` label=${opts.label}` : '';
        const thinkingTag = thinkingBudget ? ` thinking_budget=${thinkingBudget}tok` : '';
        console.log(
          `[anthropic]${labelTag} model=${this.model} total=${totalMs}ms ttft=${ttftMs}ms ` +
            `prompt=${promptTokens}tok gen=${genTokens}tok${thinkingTokens ? ` thinking_cache=${thinkingTokens}tok` : ''}${thinkingTag}`
        );
      } catch (err) {
        console.warn('[anthropic] usage logging failed:', err);
      }
    }
  }

  async extractWithTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    opts?: ExtractOptions
  ): Promise<{ toolCalls: ToolCall[]; assistantText: string }> {
    const client = await getAnthropicClient();
    const systemMsg = messages.find((m) => m.role === 'system');
    const chatMessages = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const maxTokens = Math.min(8192, Math.max(256, opts?.maxOutputTokens ?? 2048));
    const requestStart = Date.now();

    const response = await client.messages.create({
      model: this.toolModel,
      max_tokens: maxTokens,
      ...(systemMsg
        ? { system: [{ type: 'text' as const, text: systemMsg.content, cache_control: { type: 'ephemeral' as const } }] }
        : {}),
      messages: chatMessages,
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as { type: 'object'; properties: Record<string, unknown> },
      })),
      tool_choice: { type: 'auto' as const },
    });

    const toolCalls: ToolCall[] = [];
    let assistantText = '';
    for (const block of response.content) {
      if (block.type === 'tool_use') {
        toolCalls.push({ name: block.name, arguments: block.input as Record<string, unknown> });
      } else if (block.type === 'text') {
        assistantText += block.text;
      }
    }

    if (process.env.ANTHROPIC_LOG_TIMINGS !== '0') {
      const labelTag = opts?.label ? ` label=${opts.label}` : '';
      console.log(
        `[anthropic]${labelTag} model=${this.toolModel} total=${Date.now() - requestStart}ms ` +
        `prompt=${response.usage?.input_tokens ?? 0}tok gen=${response.usage?.output_tokens ?? 0}tok tools=${toolCalls.length}`
      );
    }

    return { toolCalls, assistantText };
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
