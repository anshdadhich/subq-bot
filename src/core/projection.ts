import type { SessionEvent } from "./events.ts";
import type { SessionStore } from "./store.ts";

export interface ToolCallView {
  callId: string;
  name: string;
  args: unknown;
  result?: { output: string; isError: boolean };
  approval?: { decision: "allow" | "deny"; scope: string };
}

export interface SessionView {
  botId: string;
  title: string;
  messages: { role: "human" | "assistant"; text: string }[];
  toolCalls: ToolCallView[];
  pendingApprovals: { callId: string; name: string; reason: string; risk: string }[];
  activeTurn: string | undefined;
  controlHolder: string | undefined;
  compactionThrough: number;
  error: { code: string; message: string } | undefined;
}

export const project = (events: SessionEvent[]): SessionView => {
  const view: SessionView = {
    botId: "",
    title: "",
    messages: [],
    toolCalls: [],
    pendingApprovals: [],
    activeTurn: undefined,
    controlHolder: undefined,
    compactionThrough: 0,
    error: undefined,
  };
  const calls = new Map<string, ToolCallView>();
  for (const event of events) {
    switch (event.type) {
      case "session/created":
        view.botId = event.botId;
        view.title = event.title;
        break;
      case "user/message":
        view.messages.push({ role: "human", text: event.text });
        break;
      case "assistant/message":
        view.messages.push({ role: "assistant", text: event.text });
        break;
      case "tool/call": {
        const call: ToolCallView = { callId: event.callId, name: event.name, args: event.args };
        calls.set(event.callId, call);
        view.toolCalls.push(call);
        break;
      }
      case "tool/result": {
        const call = calls.get(event.callId);
        if (call !== undefined) call.result = { output: event.output, isError: event.isError };
        break;
      }
      case "approval/requested":
        view.pendingApprovals.push({ callId: event.callId, name: event.name, reason: event.reason, risk: event.risk });
        break;
      case "approval/resolved": {
        view.pendingApprovals = view.pendingApprovals.filter((pending) => pending.callId !== event.callId);
        const call = calls.get(event.callId);
        if (call !== undefined) call.approval = { decision: event.decision, scope: event.scope };
        break;
      }
      case "compaction":
        view.compactionThrough = event.replacedThroughSeq;
        break;
      case "turn/started":
        view.activeTurn = event.turnId;
        break;
      case "turn/ended":
        if (view.activeTurn === event.turnId) view.activeTurn = undefined;
        break;
      case "control/taken":
        view.controlHolder = event.holder;
        break;
      case "control/released":
        if (view.controlHolder === event.holder) view.controlHolder = undefined;
        break;
      case "session/error":
        view.error = { code: event.code, message: event.message };
        break;
      default:
        break;
    }
  }
  return view;
};

export const projectStore = (store: SessionStore): SessionView => project(store.all());
