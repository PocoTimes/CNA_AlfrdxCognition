// Shared between the API routes and the UI. Mirrors design/DESIGN.md "Data contract",
// adapted to what the chase agent (chase/run.py) actually emits.

export type Status = "not_asked" | "asked" | "partial" | "needs_fiona" | "cleared";

export type SourceRef = {
  file: string; // path relative to the data pack
  locator: string; // "row 34", "page 1", "image (OCR)", "message 03/11/2026 21:14:08"
  excerpt?: string;
  note?: string;
};

export type Item = {
  id: string; // display id, "001"
  agentId: string; // stable id from the agent, e.g. "purpose:hug-bank-202610-0034"
  kind: string;
  title: string;
  question: string;
  amount: number | null; // computed by the agent in code, never by a model
  date: string | null;
  ask: "client" | "fiona";
  status: Status;
  isNew: boolean;
  evidence: SourceRef[];
  answer: { text: string; source: SourceRef } | null;
  resolution: string | null;
  decision: Decision | null;
  history: { at: string; text: string }[];
};

export type TraceStep = {
  at: string; // ISO time
  action: string; // verb, rendered in 500 weight
  detail: string;
  by: "code" | "model" | "human";
  refs?: SourceRef[];
  mark?: "flag" | "fiona" | "wait";
};

export type PendingAction = {
  kind: "send_message";
  summary: string;
  draftId: string;
  channel: string;
  to: string;
  text: string; // what will be sent: the agent's draft, or the reviewer's edit
  original: string; // the agent's draft, for "revert"
  edited: boolean;
  itemIds: string[];
} | null;

export type ReplyLine = { n: number; text: string; changes?: { item: string; to: Status } };

export type Decision = {
  itemId: string;
  option: string;
  note: string;
  by: string;
  at: string;
  sources: SourceRef[];
};

/** A suspicious email held by chase/phish.py until a person verifies it. */
export type Hold = {
  id: string;
  kind: "suspicious_email";
  status: "on_hold" | "verified";
  title: string;
  question: string; // what to do, using contact details already on file
  reasons: string[];
  requested_change: { sort_code: string; account_number: string } | null;
  forwarded_by: string | null;
  evidence: SourceRef[];
  resolution: string | null;
  date: string;
};

export type Stage = "empty" | "chase" | "sent" | "after_reply";

export type AppState = {
  client: { key: string; name: string; asOf: string | null };
  stage: Stage;
  run: number;
  running: boolean;
  items: Item[];
  trace: TraceStep[];
  pending: PendingAction;
  sent: { at: string; text: string; to: string; channel: string; via: string; approvedBy: string; edited?: boolean }[];
  reply: {
    at: string;
    inputs: string[];
    transcript: { file: string; lines: ReplyLine[] } | null;
    rerun: { newItems: number; duplicates: number; at: string } | null;
    counts: { cleared: number; fiona: number; waiting: number; newItems: number };
  } | null;
  message: { channel: string; to: string; text: string } | null;
  sendVia: "n8n" | "mock";
  modelPolish: boolean;
  askEnabled: boolean;
  inbox: { kind: string; file: string; text?: string; via?: string }[]; // text/via: latest client message, if any
  holds: Hold[];
  phishError: string | null;
  /** The email fraud scan's own numbers (the agent writes only the holds). */
  fraudScan: FraudScan | null;
};

export type FraudScan = { at: string; scanned: number; ms: number; sources: { label: string; n: number }[] };
