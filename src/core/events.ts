export type RiskLevel = "low" | "medium" | "high";
export type ApprovalDecision = "allow" | "deny";
export type ApprovalScope = "once" | "session" | "always";
export type ApprovalLevel = "ask" | "edits" | "auto" | "full";
export type TurnEndReason = "done" | "stopped" | "error" | "step-limit";
export type MessageSource = "human" | "routine" | "room";

export type SessionEventData =
  | { type: "session/created"; botId: string; title: string; workspace: string }
  | { type: "user/message"; text: string; source: MessageSource }
  | { type: "assistant/message"; text: string; model: string; callIds: string[] }
  | { type: "tool/call"; callId: string; name: string; args: unknown }
  | { type: "tool/result"; callId: string; name: string; output: string; isError: boolean; imagePath?: string }
  | { type: "approval/requested"; callId: string; name: string; reason: string; risk: RiskLevel }
  | { type: "approval/resolved"; callId: string; decision: ApprovalDecision; scope: ApprovalScope }
  | { type: "compaction"; summary: string; replacedThroughSeq: number }
  | { type: "control/taken"; holder: string }
  | { type: "control/released"; holder: string }
  | { type: "turn/started"; turnId: string }
  | { type: "turn/ended"; turnId: string; reason: TurnEndReason }
  | { type: "session/error"; code: string; message: string }
  | { type: "routine/triggered"; routineId: string; prompt: string };

export type SessionEvent = { seq: number; ts: string } & SessionEventData;

export const eventText = (event: SessionEvent): string => {
  switch (event.type) {
    case "user/message":
      return event.text;
    case "assistant/message":
      return event.text;
    case "tool/result":
      return event.output;
    case "session/error":
      return event.message;
    default:
      return event.type;
  }
};
