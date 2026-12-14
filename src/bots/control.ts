import { randomBytes } from "node:crypto";

export interface ControlState {
  holder: string | undefined;
  leaseId: string | undefined;
  heartbeatAt: number;
}

export const CONTROL_TTL_MS = 65_000;

export interface AcquireResult {
  state: ControlState;
  acquired: boolean;
  owned: boolean;
  leaseId?: string;
}

export class TakeControlLease {
  private holder: string | undefined;
  private leaseId: string | undefined;
  private heartbeatAt = 0;

  acquire(holder: string, now = Date.now()): AcquireResult {
    if (this.current(now) !== undefined && this.holder !== holder) {
      return { state: this.state(now), acquired: false, owned: false };
    }
    const acquired = this.current(now) === undefined;
    if (acquired) {
      this.leaseId = randomBytes(16).toString("hex");
      this.heartbeatAt = now;
    }
    this.holder = holder;
    return {
      state: this.state(now),
      acquired,
      owned: true,
      ...(this.leaseId !== undefined ? { leaseId: this.leaseId } : {}),
    };
  }

  heartbeat(leaseId: string, now = Date.now()): boolean {
    if (this.leaseId !== leaseId || this.expired(now)) return false;
    this.heartbeatAt = now;
    return true;
  }

  release(leaseId: string): boolean {
    if (this.leaseId !== leaseId) return false;
    this.holder = undefined;
    this.leaseId = undefined;
    this.heartbeatAt = 0;
    return true;
  }

  expired(now = Date.now()): boolean {
    return this.holder !== undefined && now - this.heartbeatAt > CONTROL_TTL_MS;
  }

  current(now = Date.now()): string | undefined {
    if (this.expired(now)) return undefined;
    return this.holder;
  }

  held(now = Date.now()): boolean {
    return this.current(now) !== undefined;
  }

  state(now = Date.now()): ControlState {
    const live = this.current(now) !== undefined;
    return { holder: live ? this.holder : undefined, leaseId: live ? this.leaseId : undefined, heartbeatAt: this.heartbeatAt };
  }
}
