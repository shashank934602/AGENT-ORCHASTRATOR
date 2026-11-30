// Best-effort secret redaction for anything displayed in the dashboard.
// This is defense in depth, not a guarantee: tool output can contain secrets
// in formats no pattern list anticipates.

const PATTERNS: Array<[RegExp, string]> = [
  [/sk-ant-[a-zA-Z0-9_\-]{10,}/g, 'sk-ant-[REDACTED]'],
  [/\bsk-[a-zA-Z0-9]{20,}\b/g, 'sk-[REDACTED]'],
  [/\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, '$1_[REDACTED]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, 'xox-[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]'],
  [/\bAIza[0-9A-Za-z_\-]{35}\b/g, 'AIza[REDACTED]'],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/g, '[REDACTED_JWT]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/\b(Bearer)\s+[A-Za-z0-9._\-]{16,}/gi, '$1 [REDACTED]'],
  [/(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/([^:\s/]+):([^@\s]+)@/gi, '$1://$2:[REDACTED]@'],
  // KEY=value / "key": "value" style assignments for sensitive names
  [
    /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH)[A-Z0-9_]*)(\s*[=:]\s*)(["']?)[^\s"']{4,}\3/gi,
    '$1$2$3[REDACTED]$3',
  ],
];

export function redactText(s: string): string {
  let out = s;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep);
  return out;
}

/** Deep-redact and truncate an arbitrary JSON value. */
export function redactValue(v: unknown, maxString = 2000, depth = 0): unknown {
  if (depth > 6) return '[…]';
  if (typeof v === 'string') return truncate(redactText(v), maxString);
  if (Array.isArray(v)) {
    const arr = v.slice(0, 50).map((x) => redactValue(x, maxString, depth + 1));
    if (v.length > 50) arr.push(`[… ${v.length - 50} more]`);
    return arr;
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (/^(env|environment|headers|authorization|cookie|password|secret|token|api_?key)$/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(val, maxString, depth + 1);
      }
    }
    return out;
  }
  return v;
}

export function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + `… [${s.length - n} more chars]` : s;
}

export function oneLine(s: string, n = 160): string {
  return truncate(s.replace(/\s+/g, ' ').trim(), n);
}
