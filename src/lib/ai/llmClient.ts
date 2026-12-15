/**
 * Minimal, dependency-free LLM client used by the natural-language assistant.
 *
 * Supports any OpenAI-compatible chat completions endpoint (OpenAI, Groq,
 * Together, OpenRouter, a local Ollama, ...) as well as Anthropic's Messages
 * API. Configured entirely through environment variables so the provider can
 * be swapped without code changes:
 *
 *   LLM_PROVIDER  openai | anthropic | groq | together | openrouter | ollama  (default openai)
 *   LLM_API_KEY   provider API key (not required for a local ollama)
 *   LLM_MODEL     model name (defaults per provider)
 *   LLM_BASE_URL  optional override of the API base URL
 */

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatOptions {
  temperature?: number;
  maxTokens?: number;
}

export class LlmNotConfiguredError extends Error {
  constructor() {
    super(
      'The AI assistant is not configured. Set LLM_API_KEY (and optionally LLM_PROVIDER / LLM_MODEL) in the environment.'
    );
    this.name = 'LlmNotConfiguredError';
  }
}

interface LlmConfig {
  provider: string;
  apiKey: string;
  model: string;
}

function getConfig(): LlmConfig {
  const provider = (process.env.LLM_PROVIDER || 'openai').trim().toLowerCase();
  const apiKey = (process.env.LLM_API_KEY || '').trim();
  const model = (process.env.LLM_MODEL || '').trim() || defaultModel(provider);
  return { provider, apiKey, model };
}

function defaultModel(provider: string): string {
  switch (provider) {
    case 'anthropic':
      return 'claude-3-5-sonnet-latest';
    case 'groq':
      return 'llama-3.3-70b-versatile';
    case 'openrouter':
      // OpenRouter uses "<vendor>/<model>" slugs.
      return 'openai/gpt-4o-mini';
    default:
      return 'gpt-4o-mini';
  }
}

function defaultBaseUrl(provider: string): string {
  switch (provider) {
    case 'anthropic':
      return 'https://api.anthropic.com';
    case 'groq':
      return 'https://api.groq.com/openai/v1';
    case 'together':
      return 'https://api.together.xyz/v1';
    case 'openrouter':
      return 'https://openrouter.ai/api/v1';
    case 'ollama':
      return 'http://localhost:11434/v1';
    case 'openai':
    default:
      return 'https://api.openai.com/v1';
  }
}

/** Whether an LLM provider has been configured. */
export function isLlmConfigured(): boolean {
  const { apiKey, provider } = getConfig();
  return provider === 'ollama' || Boolean(apiKey);
}

async function errorText(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, 500);
  } catch {
    return res.statusText;
  }
}

async function completeOpenAiCompatible(
  config: LlmConfig,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number
): Promise<string> {
  const baseUrl = (process.env.LLM_BASE_URL || '').trim() || defaultBaseUrl(config.provider);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: config.model,
      messages,
      temperature,
      max_tokens: maxTokens,
    }),
  });

  if (!res.ok) {
    throw new Error(`LLM request failed (${res.status}): ${await errorText(res)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('LLM returned an empty response');
  }
  return content.trim();
}

async function completeAnthropic(
  config: LlmConfig,
  messages: ChatMessage[],
  temperature: number,
  maxTokens: number
): Promise<string> {
  const baseUrl = (process.env.LLM_BASE_URL || '').trim() || defaultBaseUrl('anthropic');
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');
  const conversation = messages.filter((m) => m.role !== 'system');

  const res = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: config.model,
      system: system || undefined,
      messages: conversation,
      temperature,
      max_tokens: maxTokens,
    }),
  });

  if (!res.ok) {
    throw new Error(`LLM request failed (${res.status}): ${await errorText(res)}`);
  }

  const data = await res.json();
  const content = data?.content?.[0]?.text;
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error('LLM returned an empty response');
  }
  return content.trim();
}

/** Send a chat conversation to the configured LLM and return its reply. */
export async function chatComplete(
  messages: ChatMessage[],
  options: ChatOptions = {}
): Promise<string> {
  const config = getConfig();
  if (!isLlmConfigured()) {
    throw new LlmNotConfiguredError();
  }

  const temperature = options.temperature ?? 0.2;
  const maxTokens = options.maxTokens ?? 800;

  if (config.provider === 'anthropic') {
    return completeAnthropic(config, messages, temperature, maxTokens);
  }
  return completeOpenAiCompatible(config, messages, temperature, maxTokens);
}
