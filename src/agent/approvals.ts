import type { ApprovalDecision, ApprovalLevel, ApprovalScope, RiskLevel } from "../core/events.ts";
import type { SessionStore } from "../core/store.ts";
import { redact } from "../core/redact.ts";

export interface ApprovalRequest {
  callId: string;
  name: string;
  risk: RiskLevel;
  reason: string;
  signal?: AbortSignal;
}

export type ApprovalPolicyResult = { kind: "allow" } | { kind: "wait" };

export type ApprovalOutcome =
  | { decision: ApprovalDecision; scope: ApprovalScope }
  | { decision: "aborted"; scope: "once" }
  | { decision: "timeout"; scope: "once" };

const ORDER: Record<ApprovalLevel, number> = { ask: 0, edits: 1, auto: 2, full: 3 };

const RANK: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };

export const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

export class ApprovalService {
  private readonly level: ApprovalLevel;
  private readonly store: SessionStore;
  private readonly timeoutMs: number;
  private readonly grants = new Set<string>();
  private readonly always = new Set<string>();
  private readonly waiters = new Map<string, (outcome: ApprovalOutcome) => void>();

  constructor(options: { level: ApprovalLevel; store: SessionStore; timeoutMs?: number }) {
    this.level = options.level;
    this.store = options.store;
    this.timeoutMs = options.timeoutMs ?? APPROVAL_TIMEOUT_MS;
    for (const event of this.store.find("approval/resolved")) {
      if (event.decision !== "allow") continue;
      const call = this.store.find("tool/call").find((entry) => entry.callId === event.callId);
      if (call === undefined) continue;
      if (event.scope === "always") this.always.add(call.name);
      if (event.scope === "session") this.grants.add(call.name);
    }
  }

  policy(request: ApprovalRequest): ApprovalPolicyResult {
    if (this.level === "full") return { kind: "allow" };
    if (this.always.has(request.name) || this.grants.has(request.name)) return { kind: "allow" };
    if (RANK[request.risk] >= RANK.high) return { kind: "wait" };
    if (this.level === "ask") return { kind: "wait" };
    if (this.level === "edits") {
      const editing = request.name === "write_file" || request.reason.includes("writes a file");
      return editing ? { kind: "wait" } : { kind: "allow" };
    }
    return { kind: "allow" };
  }

  async requestApproval(request: ApprovalRequest): Promise<ApprovalOutcome> {
    if (request.signal?.aborted === true) return { decision: "aborted", scope: "once" };
    await this.store.append({
      type: "approval/requested",
      callId: request.callId,
      name: request.name,
      reason: redact(request.reason),
      risk: request.risk,
    });
    return await new Promise<ApprovalOutcome>((resolve) => {
      let settled = false;
      const finish = (outcome: ApprovalOutcome): void => {
        if (settled) return;
        settled = true;
        this.waiters.delete(request.callId);
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
        resolve(outcome);
      };
      const giveUp = (outcome: ApprovalOutcome): void => {
        if (settled) return;
        if (this.waiters.get(request.callId) !== finish) {
          finish(outcome);
          return;
        }
        this.waiters.delete(request.callId);
        void this.store
          .append({ type: "approval/resolved", callId: request.callId, decision: "deny", scope: "once" })
          .then(() => finish(outcome));
      };
      const onAbort = (): void => giveUp({ decision: "aborted", scope: "once" });
      const timer = setTimeout(() => giveUp({ decision: "timeout", scope: "once" }), this.timeoutMs);
      this.waiters.set(request.callId, finish);
      request.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async resolve(callId: string, decision: ApprovalDecision, scope: ApprovalScope): Promise<boolean> {
    const waiter = this.waiters.get(callId);
    if (waiter === undefined) return false;
    this.waiters.delete(callId);
    await this.store.append({ type: "approval/resolved", callId, decision, scope });
    if (decision === "allow") {
      if (scope === "always") this.always.add(this.nameFor(callId));
      if (scope === "session") this.grants.add(this.nameFor(callId));
    }
    waiter({ decision, scope });
    return true;
  }

  private nameFor(callId: string): string {
    const call = this.store.find("tool/call").find((event) => event.callId === callId);
    return call?.name ?? "";
  }

  async settleAll(decision: ApprovalDecision): Promise<void> {
    for (const [callId, waiter] of [...this.waiters]) {
      await this.store.append({ type: "approval/resolved", callId, decision, scope: "once" });
      waiter({ decision, scope: "once" });
    }
  }

  pending(): string[] {
    return [...this.waiters.keys()];
  }

  currentLevel(): ApprovalLevel {
    return this.level;
  }

  static levelRank(level: ApprovalLevel): number {
    return ORDER[level];
  }
}
