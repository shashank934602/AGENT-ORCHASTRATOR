// API list prices used ONLY to produce cost *estimates*.
// Claude Max / Pro subscriptions are not billed per token; these numbers show
// what equivalent usage would cost at Anthropic first-party API list prices.
// Source: Anthropic model pricing table (cached 2026-11-03). Edit freely.

import type { TokenUsage } from './types.ts';

export interface ModelPrice {
  input: number; // USD per 1M tokens
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
}

function std(input: number, output: number, cacheRead = input * 0.1): ModelPrice {
  return { input, output, cacheRead, cacheWrite5m: input * 1.25, cacheWrite1h: input * 2 };
}

// Longest prefix wins, so 'claude-opus-5-5' beats 'claude-opus-5'.
export const PRICES: Record<string, ModelPrice> = {
  'claude-fable-5-2': std(8, 40, 0.2),
  'claude-mythos-5-2': std(8, 40, 0.2),
  'claude-fable-5-1': std(10, 50),
  'claude-mythos-5-1': std(10, 50),
  'claude-fable-5': std(10, 50),
  'claude-opus-5-5': std(4, 20, 0.2),
  'claude-opus-5': std(5, 25),
  'claude-opus-4-8': std(5, 25),
  'claude-opus-4-7': std(5, 25),
  'claude-opus-4-6': std(5, 25),
  'claude-opus-4-5': std(5, 25),
  'claude-opus-4': std(15, 75),
  'claude-sonnet-5-5': std(2, 10, 0.1),
  'claude-sonnet-5': std(2, 10),
  'claude-sonnet-4': std(3, 15),
  'claude-haiku-5-5': std(0.1, 0.5),
  'claude-haiku-4-5': std(1, 5),
  'claude-3-5-haiku': std(0.8, 4),
};

export const PRICING_NOTE =
  'Estimated at Anthropic API list prices. Subscription plans (Pro/Max) are not billed per token.';

export function priceFor(model: string | null | undefined): ModelPrice | null {
  if (!model) return null;
  const m = model.toLowerCase().replace(/\[.*\]$/, '');
  let best: string | null = null;
  for (const key of Object.keys(PRICES)) {
    if (m.startsWith(key) && (!best || key.length > best.length)) best = key;
  }
  return best ? PRICES[best] : null;
}

export function estimateCost(model: string | null | undefined, u: TokenUsage): number | null {
  const p = priceFor(model);
  if (!p) return null;
  return (
    (u.input * p.input +
      u.output * p.output +
      u.cacheRead * p.cacheRead +
      u.cacheWrite5m * p.cacheWrite5m +
      u.cacheWrite1h * p.cacheWrite1h) /
    1_000_000
  );
}

export function emptyUsage(): TokenUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
}
