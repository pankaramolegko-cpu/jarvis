import type { ModelInfo } from '../../shared/types';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmTarget {
  baseUrl: string;
  model: string;
  apiKey?: string;
  temperature: number;
  timeoutMs?: number;
}

export interface LlmResult {
  content: string;
  toolCalls: ToolCall[];
  usage?: { prompt?: number; completion?: number };
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

function endpoint(baseUrl: string): string {
  let u = baseUrl.trim().replace(/\/+$/, '');
  if (!u) u = 'http://127.0.0.1:11434/v1';
  if (/\/chat\/completions$/.test(u)) return u;
  return `${u}/chat/completions`;
}

function modelsEndpoint(baseUrl: string): string {
  let u = baseUrl.trim().replace(/\/+$/, '');
  if (!u) u = 'http://127.0.0.1:11434/v1';
  u = u.replace(/\/chat\/completions$/, '');
  return `${u}/models`;
}

const NON_CHAT = /whisper|tts|orpheus|embed|guard|rerank|moderation|dall-e|vision-preview|audio/i;

/** Lists chat-capable model IDs from an OpenAI-compatible endpoint. */
export async function listModels(baseUrl: string, apiKey?: string, timeoutMs = 15000): Promise<ModelInfo[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  try {
    const res = await fetch(modelsEndpoint(baseUrl), { headers, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string };
        if (typeof j.error === 'string') detail = j.error;
        else if (j.error?.message) detail = j.error.message;
      } catch {
        /* keep raw */
      }
      throw new LlmError(`${res.status} ${detail}`, res.status);
    }
    const parsed = JSON.parse(text) as {
      data?: Array<{ id?: string; context_window?: number; context_length?: number }>;
    };
    const rows = Array.isArray(parsed.data) ? parsed.data : [];
    return rows
      .map((m) => ({ id: String(m.id || '').trim(), context: m.context_window ?? m.context_length }))
      .filter((m) => m.id && !NON_CHAT.test(m.id))
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new LlmError('The model list request timed out.');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function complete(target: LlmTarget, messages: LlmMessage[], tools: ToolSchema[]): Promise<LlmResult> {
  return request(target, messages, tools);
}

function isBadToolJson(err: unknown): boolean {
  return err instanceof LlmError && err.status === 400 && /tool call arguments/i.test(err.message);
}

/**
 * Groq occasionally rejects a completion because the model emitted malformed
 * JSON inside a tool call. That is a one-off generation fault, so retry once
 * (slightly cooler) before giving up on the provider.
 */
export async function completeResilient(
  target: LlmTarget,
  messages: LlmMessage[],
  tools: ToolSchema[],
): Promise<LlmResult> {
  try {
    return await request(target, messages, tools);
  } catch (err) {
    if (!isBadToolJson(err)) throw err;
    return request({ ...target, temperature: Math.min(target.temperature, 0.2) }, messages, tools);
  }
}

async function request(target: LlmTarget, messages: LlmMessage[], tools: ToolSchema[]): Promise<LlmResult> {

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), target.timeoutMs ?? 90000);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (target.apiKey) headers.Authorization = `Bearer ${target.apiKey}`;

  const body: Record<string, unknown> = {
    model: target.model,
    messages,
    temperature: target.temperature,
    stream: false,
    max_tokens: 900,
  };
  if (tools.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  try {
    const res = await fetch(endpoint(target.baseUrl), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 400);
      try {
        const j = JSON.parse(text) as { error?: { message?: string } | string };
        if (typeof j.error === 'string') detail = j.error;
        else if (j.error?.message) detail = j.error.message;
      } catch {
        /* keep raw */
      }
      throw new LlmError(`${res.status} ${detail}`, res.status);
    }
    let parsed: {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new LlmError('The model returned an invalid response.');
    }
    const msg = parsed.choices?.[0]?.message;
    if (!msg) throw new LlmError('The model returned no message.');
    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const toolCalls: ToolCall[] = rawCalls
      .filter((c) => c && c.function && typeof c.function.name === 'string')
      .map((c, i) => ({
        id: c.id || `call_${Date.now()}_${i}`,
        type: 'function',
        function: { name: c.function!.name!, arguments: c.function!.arguments || '{}' },
      }));
    return {
      content: (msg.content || '').trim(),
      toolCalls,
      usage: {
        prompt: parsed.usage?.prompt_tokens,
        completion: parsed.usage?.completion_tokens,
      },
    };
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new LlmError('The model took too long to answer.');
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}
