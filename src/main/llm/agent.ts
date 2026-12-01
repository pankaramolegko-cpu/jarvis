import type { ChatEvent } from '../../shared/types';
import { log } from '../logger';
import { loadMemory } from '../actions/system';
import { DEFAULT_ONLINE_MODEL, patchSettings } from '../store';
import { buildSystemPrompt } from './prompt';
import { completeResilient, LlmError, type LlmMessage, type LlmTarget } from './client';
import { runTool, TOOLS, type ToolContext } from './tools';

const MAX_ROUNDS = 5;
const MAX_HISTORY = 16;

export class Agent {
  private history: LlmMessage[] = [];
  private busy = false;
  private onlineModelOverride: string | null = null;

  constructor(
    private readonly ctx: ToolContext,
    private readonly apiKey: () => string,
    private readonly emit: (e: ChatEvent) => void,
  ) {}

  reset(): void {
    this.history = [];
  }

  private target(provider: 'online' | 'offline'): LlmTarget {
    const s = this.ctx.getSettings();
    if (provider === 'online') {
      return {
        baseUrl: s.ai.online.baseUrl,
        model: this.onlineModelOverride ?? s.ai.online.model,
        apiKey: this.apiKey(),
        temperature: s.ai.temperature,
        timeoutMs: 90000,
      };
    }
    return {
      baseUrl: s.ai.offline.baseUrl,
      model: s.ai.offline.model,
      temperature: s.ai.temperature,
      timeoutMs: 180000,
    };
  }

  async ask(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    if (this.busy) {
      this.emit({ type: 'error', message: 'Still working on the last request.' });
      return;
    }
    this.busy = true;

    const settings = this.ctx.getSettings();
    let provider: 'online' | 'offline';
    if (settings.ai.mode === 'online') provider = 'online';
    else if (settings.ai.mode === 'offline') provider = 'offline';
    else provider = this.apiKey() ? 'online' : 'offline';

    if (provider === 'online' && !this.apiKey()) {
      this.emit({ type: 'error', message: 'No API key yet. Open Settings → AI and paste your Groq key, or switch to Offline mode.' });
      this.busy = false;
      return;
    }

    const system = buildSystemPrompt(settings, this.ctx.getApps(), loadMemory(), this.ctx.scene?.current() ?? null);
    const messages: LlmMessage[] = [
      { role: 'system', content: system },
      ...this.history,
      { role: 'user', content: clean },
    ];

    if (settings.ai.mode === 'auto') this.emit({ type: 'mode', mode: provider, note: provider === 'offline' ? 'No cloud key — using local model' : undefined });

    let final = '';
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let result;
        try {
          result = await completeResilient(this.target(provider), messages, TOOLS);
        } catch (err) {
          const raw = (err as Error).message || '';
          const retired = /decommission|retired|model_not_found|does not exist|invalid model/i.test(raw);
          const retryable =
            settings.ai.mode === 'auto' && provider === 'online' && (err instanceof LlmError || err instanceof TypeError);
          if (provider === 'online' && retired && settings.ai.online.model !== DEFAULT_ONLINE_MODEL) {
            // The configured model was pulled by the provider (Groq retired
            // llama-3.3-70b-versatile in Aug 2026). Move to a current one and
            // remember the choice so the next launch just works.
            log('cloud model retired, switching', raw);
            this.onlineModelOverride = DEFAULT_ONLINE_MODEL;
            patchSettings({ ai: { online: { model: DEFAULT_ONLINE_MODEL } } });
            this.emit({
              type: 'mode',
              mode: 'online',
              note: `That cloud model was retired — switched to ${DEFAULT_ONLINE_MODEL}.`,
            });
            result = await completeResilient(this.target(provider), messages, TOOLS);
          } else if (retryable) {
            log('online provider failed, falling back to local', (err as Error).message);
            this.emit({ type: 'mode', mode: 'offline', note: 'Cloud unavailable — using local model' });
            provider = 'offline';
            result = await completeResilient(this.target(provider), messages, TOOLS);
          } else {
            throw err;
          }
        }

        if (result.toolCalls.length) {
          messages.push({ role: 'assistant', content: result.content || '', tool_calls: result.toolCalls });
          for (const call of result.toolCalls) {
            let args: unknown = {};
            try {
              args = JSON.parse(call.function.arguments || '{}');
            } catch {
              args = {};
            }
            const outcome = await runTool(call.function.name, args, this.ctx);
            this.emit({ type: 'tool', name: call.function.name, detail: outcome.summary, ok: outcome.ok });
            messages.push({ role: 'tool', tool_call_id: call.id, content: outcome.forModel });
          }
          continue;
        }

        final = result.content.trim();
        break;
      }

      if (!final) final = 'Done.';

      this.history.push({ role: 'user', content: clean }, { role: 'assistant', content: final });
      if (this.history.length > MAX_HISTORY) this.history = this.history.slice(-MAX_HISTORY);
      this.emit({ type: 'done', text: final, provider: provider === 'online' ? 'cloud' : 'local' });
    } catch (err) {
      const message = friendlyError(err, provider, !!this.apiKey());
      log('agent error', err);
      this.emit({ type: 'error', message });
    } finally {
      this.busy = false;
    }
  }
}

function friendlyError(err: unknown, provider: 'online' | 'offline', hasKey: boolean): string {
  const raw = (err as Error).message || String(err);
  if (/decommission|retired|model_not_found|does not exist|invalid model/i.test(raw)) {
    return 'That cloud model is not available. Open Settings → AI, press "Load models" and pick one that still exists.';
  }
  if (raw.includes('401') || raw.includes('403')) return 'The cloud API key was rejected. Check it in Settings → AI.';
  if (raw.includes('429')) return 'The cloud API is rate limited right now. Try again in a moment, or switch to Offline.';
  if (provider === 'offline') {
    if (raw.includes('fetch failed') || raw.includes('ECONNREFUSED') || raw.includes('aborted') || raw.includes('timed out')) {
      return 'Local model not reachable. Start Ollama (Settings → AI → Install) or switch to Online mode.';
    }
    if (raw.includes('404') || raw.includes('model')) {
      return 'The local model is missing. Settings → AI → Install Ollama & model.';
    }
    return `Local model error: ${raw.slice(0, 160)}`;
  }
  if (raw.toLowerCase().includes('fetch failed') || raw.includes('ENOTFOUND')) {
    return hasKey ? 'Cannot reach the cloud API. Check your connection or switch to Offline mode.' : 'No API key configured.';
  }
  return raw.slice(0, 200) || 'Something went wrong.';
}
