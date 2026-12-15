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
  baseUrl: string;
}

function getConfig(): LlmConfig {
  const provider = (process.env.LLM_PROVIDER || '').trim().toLowerCase();
  const apiKey = (process.env.LLM_API_KEY || '').trim();
  const model = (process.env.LLM_MODEL || '').trim();
  const baseUrl = (process.env.LLM_BASE_URL || '').trim();
  return { provider, apiKey, model, baseUrl };
}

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
  const baseUrl = config.baseUrl || 'https://api.openai.com/v1';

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
  const baseUrl = config.baseUrl || 'https://api.anthropic.com';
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