import type { RiskLevel } from "../core/events.ts";

export interface RiskAssessment {
  level: RiskLevel;
  reasons: string[];
}

const DESTRUCTIVE = /(\brm\b|\brmdir\b|\bdel\b|\bformat\b|\bmkfs\b|\bdd\b|\bshutdown\b|\breboot\b|remove-item|\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+--force)|\bDROP\s+(TABLE|DATABASE)\b|\btruncate\s+table\b)/i;
const SECRET_PATHS = /(\.env\b|id_rsa|id_ed25519|\.ssh[\\/]|credentials|secrets?\.(json|ya?ml|txt)|\.npmrc|\.pypirc|\.aws[\\/]|\.netrc|token)/i;
const OUTBOUND = /(\bcurl\b[^|]*\s(-d|--data|--upload-file|-T)\b|\bwget\b[^|]*--post|\bmail\b|\bsendmail\b|\bgit\s+push\b|\bgh\s+(pr|issue|release)\s+create|\bnpm\s+publish\b)/i;
const PRIVILEGED = /(^|\s)(sudo|runas|chmod\s+777|chown\s+-R)(\s|$)/i;

export const assessCommand = (command: string): RiskAssessment => {
  const reasons: string[] = [];
  let level: RiskLevel = "low";
  const raise = (next: RiskLevel, reason: string): void => {
    const order = { low: 0, medium: 1, high: 2 } as const;
    if (order[next] > order[level]) level = next;
    reasons.push(reason);
  };
  if (DESTRUCTIVE.test(command)) raise("high", "destructive command");
  if (PRIVILEGED.test(command)) raise("high", "privileged command");
  if (SECRET_PATHS.test(command)) raise("high", "touches secrets");
  if (OUTBOUND.test(command)) raise("medium", "sends data outside the machine");
  return { level, reasons };
};

export const assessPath = (path: string, writing: boolean): RiskAssessment => {
  const reasons: string[] = [];
  let level: RiskLevel = "low";
  if (SECRET_PATHS.test(path)) {
    level = "high";
    reasons.push("touches a secret path");
  } else if (writing) {
    level = "medium";
    reasons.push("writes a file");
  }
  return { level, reasons };
};
