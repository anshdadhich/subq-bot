const HOLDERS = new Set<string>();

const forms = (secret: string): string[] => {
  const encoded = [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), new URLSearchParams({ v: secret }).toString().slice(2)];
  return [...new Set(encoded)].filter((form) => form.length >= 4);
};

export const registerSecret = (secret: string): void => {
  if (secret.trim().length >= 4) HOLDERS.add(secret);
};

export const clearSecrets = (): void => {
  HOLDERS.clear();
};

const SHAPE_REDACTIONS: [RegExp, string][] = [
  [/\b(sk|pk|ghp|gho|ghs|glpat|xox[abps]|AKIA)[A-Za-z0-9_-]{10,}\b/g, "[redacted key]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]"],
  [/\bBasic\s+[A-Za-z0-9+/=]{8,}/gi, "Basic [redacted]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted private key]"],
  [/\b(password|passwd|secret|token|api[_-]?key)\s*[=:]\s*["']?[^\s"']{6,}/gi, "$1=[redacted]"],
  [/(--token[= ])[^\s]+/g, "$1[redacted]"],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[redacted]@"],
];

export const redact = (text: string): string => {
  let output = text;
  for (const secret of HOLDERS) {
    for (const form of forms(secret)) output = output.split(form).join("[redacted]");
  }
  for (const [pattern, replacement] of SHAPE_REDACTIONS) output = output.replace(pattern, replacement);
  return output;
};
