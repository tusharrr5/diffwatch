// Structured JSON logs for the App, one line per event, with secrets removed before writing.
// Takes: an event name and fields. Returns: nothing; writes to a sink (stdout by default).
// Secrets are removed twice: known values (the webhook secret, tokens issued) and token-shaped text.

export type LogFields = Record<string, unknown>;
export type Logger = {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /**
   * Registers a value that must never appear in a log line. `temporary` values (installation tokens,
   * valid for an hour) are kept for the last MAX_TEMPORARY_SECRETS only, so a long-running App doesn't
   * grow without bound; token-shaped text is redacted by pattern anyway.
   */
  secret(value: string, options?: { temporary?: boolean }): void;
};

/** GitHub token prefixes (ghs_ installation, ghp_ personal, gho_ OAuth, ghu_/ghr_ user), PEM keys, JWTs. */
const TOKEN_SHAPES = [
  /\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /(authorization["':\s]+)(bearer|token|basic)\s+[^\s"',}]+/gi,
];

export function redact(text: string, secrets: Iterable<string>): string {
  let out = text;
  for (const value of secrets) if (value.length >= 8) out = out.split(value).join('[redacted]');
  for (const shape of TOKEN_SHAPES) out = out.replace(shape, (match, ...groups) => (shape.source.startsWith('(authorization') ? `${groups[0]}[redacted]` : '[redacted]'));
  return out;
}

/** How many temporary secrets are remembered (a few per installation per day is typical). */
export const MAX_TEMPORARY_SECRETS = 1000;

export function createLogger(sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`), now: () => Date = () => new Date()): Logger {
  const secrets = new Set<string>();
  const temporary: string[] = [];
  const write = (level: string, event: string, fields: LogFields = {}) => {
    const safe = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value instanceof Error ? value.message : value]));
    sink(redact(JSON.stringify({ time: now().toISOString(), level, event, ...safe }), secrets));
  };
  return {
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    secret: (value, options) => {
      if (value.length < 8 || secrets.has(value)) return;
      secrets.add(value);
      if (options?.temporary !== true) return;
      temporary.push(value);
      if (temporary.length > MAX_TEMPORARY_SECRETS) secrets.delete(temporary.shift()!);
    },
  };
}
