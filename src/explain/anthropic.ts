// The Anthropic provider for the opt-in explanation layer (decision #78). Takes: a key the user supplies
// (ANTHROPIC_API_KEY), optional model and limits. Returns: a Provider that makes one bounded request with
// structured output. Any refusal, truncation or error throws, so the caller falls back to report text.
import Anthropic from '@anthropic-ai/sdk';
import type { Provider } from './grounded.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

export type AnthropicOptions = {
  apiKey: string;
  model?: string;
  /** Per request; the SDK's own default is 10 minutes, far too long for a PR comment. */
  timeoutMs?: number;
  maxTokens?: number;
  /** Tests pass a fake fetch; nothing else should. */
  fetch?: typeof fetch;
  baseURL?: string;
};

export class ProviderError extends Error {}

export function anthropicProvider(options: AnthropicOptions): Provider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    timeout: options.timeoutMs ?? 30_000,
    // One retry on a transient error; the explanation layer never retries beyond that (request budget).
    maxRetries: 1,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.baseURL === undefined ? {} : { baseURL: options.baseURL }),
  });
  return async ({ system, user, schema }) => {
    let response;
    try {
      response = await client.beta.messages.create({
        model: options.model ?? DEFAULT_MODEL,
        max_tokens: options.maxTokens ?? 4000,
        system,
        messages: [{ role: 'user', content: user }],
        // Rewording short facts needs little thinking; low effort keeps cost and latency down.
        output_config: { effort: 'low', format: { type: 'json_schema', schema: schema as Record<string, unknown> } },
        // A declined request is retried server-side on a model chosen by refusal category.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
    } catch (error) {
      // The SDK's messages never contain the key; the status and class are enough to act on.
      throw new ProviderError(error instanceof Anthropic.APIError ? `Anthropic API error ${error.status ?? ''}`.trim() : `Anthropic request failed: ${(error as Error).name}`);
    }
    if (response.stop_reason === 'refusal') throw new ProviderError('the model declined');
    if (response.stop_reason === 'max_tokens') throw new ProviderError('the answer was cut off at the token limit');
    const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
    if (text.trim() === '') throw new ProviderError('the answer had no text');
    return text;
  };
}
