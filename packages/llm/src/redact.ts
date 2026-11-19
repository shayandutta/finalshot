/**
 * Mask anything that looks like a secret before it reaches a log line
 * (SPEC §6.1). Google API keys, bearer tokens, long hex/base64 blobs.
 */
const PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z_-]{35}/g, // Google API key
  /Bearer\s+[A-Za-z0-9._~+/-]+=*/g,
  /\b(sk|pk|key|token)[-_][A-Za-z0-9]{16,}\b/gi,
  /\b[A-Fa-f0-9]{40,}\b/g,
];

export function redact(text: string): string {
  return PATTERNS.reduce((out, re) => out.replace(re, "[redacted]"), text);
}
