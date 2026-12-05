// Server-only bridge to the chase agent (chase/run.py, Python).
// The UI never computes figures or invents trace steps: every step below is written
// as the agent is actually run, from what it actually returned.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  FraudScan, AppState, Decision, Hold, Item, PendingAction, ReplyLine, SourceRef, Stage, Status, TraceStep,
} from "./types";

// ---------------------------------------------------------------- paths
const FRONTEND = process.cwd();
export const PACK = path.resolve(process.env.PACK_DIR ?? path.join(FRONTEND, ".."));
const CHASE = path.join(PACK, "chase");
const STATE_DIR = path.join(FRONTEND, ".agent-state");
const OUT = path.join(STATE_DIR, "out");
// The agent's own detect snapshot: `reply` always restarts from it, so re-running a reply is safe.
const SNAPSHOT_NAME = ".state_chase_internal.json";
const STORE = path.join(STATE_DIR, "store.json");
const TRACE_LOG = path.join(STATE_DIR, "trace.jsonl");
const CLIENT = "hughes";
// Where the client's reply is read from. With n8n, Sam's replies arrive at POST /api/reply and are saved in
// LIVE_INBOX (never inside the pack's own folders). Mocked send: the pack's real reply in this-week/<client>.
const LIVE_INBOX_ROOT = path.join(PACK, "integration", "inbox");
export const LIVE_INBOX = path.resolve(PACK, process.env.INBOX_DIR ?? path.join("integration", "inbox", "simulated", CLIENT));
const INBOX = process.env.N8N_WEBHOOK_URL ? LIVE_INBOX : path.join(PACK, "this-week", CLIENT);
const PYTHON = process.env.PYTHON ?? "python3";
const REVIEWER = "Tom";

// ---------------------------------------------------------------- agent output (chase/README.md contract)
type AgentItem = {
  id: string; kind: string; ask: "client" | "fiona"; status: "open" | "needs_fiona" | "resolved";
  title: string; question: string; amount: number | null; date: string | null;
  evidence: SourceRef[]; answer: { text: string; source: SourceRef } | null;
  resolution: string | null; new?: boolean;
};
type AgentState = {
  client: string; client_name: string; as_of: string; stage: "chase" | "after_reply";
  inputs: string[]; summary: Record<string, number>;
  message: { channel: string; to: string; text: string }; items: AgentItem[];
  holds?: Hold[]; // payment-fraud holds from `run.py phish` (firm-wide, not just this client)
};

// ---------------------------------------------------------------- UI store
type Store = {
  run: number;
  stage: Stage;
  order: string[]; // agent ids, in first-seen order -> display ids 001, 002, ...
  trace: TraceStep[];
  pending: PendingAction;
  sent: AppState["sent"];
  reply: (NonNullable<AppState["reply"]> & { hash: string }) | null;
  decisions: Record<string, Decision>;
  phishError?: string | null; // why the email scan couldn't run, shown instead of silently skipping
  fraudScan?: FraudScan | null;
  history: Record<string, { at: string; text: string }[]>;
};

const emptyStore = (): Store => ({
  run: 0, stage: "empty", order: [], trace: [], pending: null, sent: [], reply: null, decisions: {}, history: {},
});

async function loadStore(): Promise<Store> {
  try {
    return { ...emptyStore(), ...JSON.parse(await fs.readFile(STORE, "utf8")) };
  } catch {
    return emptyStore();
  }
}

async function saveStore(s: Store) {
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.writeFile(STORE, JSON.stringify(s, null, 2));
}

async function readAgent(dir = OUT): Promise<AgentState | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, "open_items.json"), "utf8"));
  } catch {
    return null;
  }
}

// One action at a time: double clicks must not run the agent twice.
let queue: Promise<unknown> = Promise.resolve();
let running = false;
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(async () => {
    running = true;
    try {
      return await fn();
    } finally {
      running = false;
    }
  });
  queue = next.catch(() => undefined);
  return next;
}

// ---------------------------------------------------------------- helpers
const now = () => new Date().toISOString();
const pad = (n: number) => String(n).padStart(3, "0");
const displayId = (s: Store, agentId: string) => pad(s.order.indexOf(agentId) + 1);

function step(s: Store, st: Omit<TraceStep, "at"> & { at?: string }) {
  const full: TraceStep = { at: st.at ?? now(), ...st };
  s.trace.push(full);
  return fs.appendFile(TRACE_LOG, JSON.stringify({ run: s.run, ...full }) + "\n").catch(() => undefined);
}

function addHistory(s: Store, agentId: string, text: string, at = now()) {
  (s.history[agentId] ??= []).push({ at, text });
}

function runAgent(args: string[]): Promise<{ ms: number; stdout: string }> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const p = spawn(/*turbopackIgnore: true*/ PYTHON, ["run.py", ...args], { cwd: CHASE, env: process.env });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) =>
      code === 0
        ? resolve({ ms: Date.now() - t0, stdout: out })
        : reject(new Error(`chase agent exited ${code}: ${(err || out).trim().slice(-600)}`)),
    );
  });
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p)));
    else out.push(p);
  }
  return out.sort();
}

async function hashFiles(files: string[]) {
  const h = createHash("sha1");
  for (const f of files) {
    h.update(path.relative(PACK, f));
    h.update(await fs.readFile(f));
  }
  return h.digest("hex");
}

function uiStatus(s: Store, it: AgentItem): Status {
  if (s.decisions[it.id]) return "cleared";
  if (it.status === "resolved") return "cleared";
  if (it.status === "needs_fiona") return "needs_fiona";
  return s.stage === "chase" ? "not_asked" : "asked";
}

const statusWord: Record<Status, string> = {
  not_asked: "not asked", asked: "asked", partial: "partial", needs_fiona: "to Fiona", cleared: "cleared",
};

function draftPending(agent: AgentState, followUp: boolean): PendingAction {
  const asks = agent.items.filter((i) => i.ask === "client" && i.status === "open");
  const n = asks.length;
  return {
    kind: "send_message",
    draftId: randomUUID().slice(0, 8),
    summary: followUp
      ? `Send follow-up to ${agent.client_name.split(" (")[0]}, ${n} question${n === 1 ? "" : "s"} left`
      : `Send ${n} question${n === 1 ? "" : "s"} to ${agent.client_name.split(" (")[0]}`,
    channel: agent.message.channel,
    to: agent.message.to,
    text: agent.message.text,
    original: agent.message.text,
    edited: false,
    itemIds: asks.map((i) => i.id),
  };
}

// ---------------------------------------------------------------- state for the UI
async function transcriptLines(agent: AgentState, s: Store): Promise<{ file: string; lines: ReplyLine[] } | null> {
  const file = agent.inputs.find((f) => f.includes("/transcripts/"));
  if (!file) return null;
  const text = (await fs.readFile(path.join(PACK, file), "utf8")).trim();
  const sentences = text.match(/[^.!?]+(?:\.\.\.|[.!?])+["']?|[^.!?]+$/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
  const lines = sentences.map((t, i): ReplyLine => {
    const hit = agent.items.find((it) => it.answer && it.answer.source.file === file && it.answer.text.includes(t));
    return hit
      ? { n: i + 1, text: t, changes: { item: displayId(s, hit.id), to: uiStatus(s, hit) } }
      : { n: i + 1, text: t };
  });
  return { file, lines };
}

/** What the Ask backend answers from: the agent's own items and holds for this run, in the agent's
 *  shape (chase/ask_server.py reads status open|needs_fiona|resolved, evidence, answer.text). */
export async function askContext() {
  const s = await loadStore();
  const agent = s.stage === "empty" ? null : await readAgent();
  return agent ? { client: CLIENT, items: agent.items, holds: agent.holds ?? [] } : null;
}

export async function getState(): Promise<AppState> {
  const s = await loadStore();
  const agent = s.stage === "empty" ? null : await readAgent();
  const items: Item[] = (agent?.items ?? []).map((it) => ({
    id: displayId(s, it.id),
    agentId: it.id,
    kind: it.kind,
    title: it.title,
    question: it.question,
    amount: it.amount,
    date: it.date,
    ask: it.ask,
    status: uiStatus(s, it),
    isNew: !!it.new,
    evidence: it.evidence,
    answer: it.answer,
    resolution: it.resolution,
    decision: s.decisions[it.id] ?? null,
    history: s.history[it.id] ?? [],
  }));
  return {
    client: { key: CLIENT, name: agent?.client_name ?? "Sam Hughes (Hughes Build & Renovate)", asOf: agent?.as_of ?? null },
    stage: s.stage,
    run: s.run,
    running,
    items,
    trace: s.trace,
    pending: s.pending,
    sent: s.sent,
    reply: s.reply && agent ? { ...s.reply, transcript: await transcriptLines(agent, s) } : null,
    message: agent?.message ?? null,
    sendVia: process.env.N8N_WEBHOOK_URL ? "n8n" : "mock",
    modelPolish: !!process.env.GEMINI_API_KEY,
    askEnabled: !!process.env.ASK_AGENT_URL,
    inbox: s.stage === "empty" || s.stage === "chase" ? [] : await inboxSummary(),
    holds: agent?.holds ?? [],
    phishError: s.phishError ?? null,
    fraudScan: s.fraudScan ?? null,
  };
}

/** What has arrived from the client, for the "Sam replied" notice: real files in this-week/<client>. */
async function inboxSummary(): Promise<AppState["inbox"]> {
  const out: AppState["inbox"] = [];
  try {
    for (const f of await listFiles(INBOX)) {
      const rel = path.relative(PACK, f).split(path.sep).join("/"); // forward slashes on Windows too
      if (rel.includes("/transcripts/") && f.endsWith(".txt")) out.push({ kind: "Voice note", file: rel });
      else if (/\.(ogg|opus|mp3)$/i.test(f)) out.push({ kind: "Listen", file: rel }); // the voice note itself, plays in the drawer
      else if (rel.includes("/bank/") && f.endsWith(".csv")) out.push({ kind: "Bank statement", file: rel });
      else if (rel.endsWith("/_chat.txt")) out.push({ kind: "Messages", file: rel, ...(await latestClientMessage(f)) });
    }
  } catch {
    /* no inbox yet */
  }
  return out;
}

// ---------------------------------------------------------------- client replies arriving from n8n
// Saved in the pack's own layout (iPhone WhatsApp export + bank/ + transcripts/), so `run.py reply` reads them
// exactly like this-week/<client>. Written without the action lock on purpose: n8n posts the reply while the
// "Approve and send" action is still waiting for n8n, so taking the lock here would deadlock.
const CHAT_FILE = () => path.join(LIVE_INBOX, "whatsapp", "WhatsApp Chat - Sam Hughes", "_chat.txt");
const REPLY_LOG = () => path.join(LIVE_INBOX, "..", "_log.jsonl");
// Files a reply may attach, by token: a whitelist, so a webhook can never make the app copy arbitrary files.
const ATTACHMENTS: Record<string, string> = {
  bank_statement: "this-week/hughes/bank/Statement_2026-09-01_2026-11-30.csv",
};

const chatStamp = (d = new Date()) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `[${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}, ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}]`;
};

function assertLiveInbox() {
  if (!LIVE_INBOX.startsWith(LIVE_INBOX_ROOT + path.sep)) throw new Error("INBOX_DIR must be inside integration/inbox/.");
}

/** ElevenLabs speech-to-text: what the app "hears" in a voice note, exactly as it would for a real client. */
async function transcribe(file: string): Promise<{ text: string | null; note: string }> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return { text: null, note: "ELEVENLABS_API_KEY not set" };
  try {
    const form = new FormData();
    form.append("model_id", process.env.ELEVENLABS_STT_MODEL ?? "scribe_v2");
    form.append("file", new Blob([new Uint8Array(await fs.readFile(file))], { type: "audio/ogg" }), path.basename(file));
    const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": key }, body: form });
    if (!r.ok) return { text: null, note: `ElevenLabs STT HTTP ${r.status}: ${(await r.text()).slice(0, 200)}` };
    const text = String((await r.json()).text ?? "").trim();
    return { text: text || null, note: "ElevenLabs speech-to-text" };
  } catch (e) {
    return { text: null, note: `ElevenLabs STT failed: ${e instanceof Error ? e.message : e}` };
  }
}

export async function saveClientReply(r: {
  client?: string; from?: string; text?: string; attachments?: string[]; staged?: boolean; via?: string;
  audio_base64?: string; audio_name?: string; // a voice note (e.g. Sam voiced by ElevenLabs text-to-speech in n8n)
}) {
  assertLiveInbox();
  if ((r.client ?? CLIENT) !== CLIENT) throw new Error(`Unknown client: ${r.client}`);
  let text = (r.text ?? "").replace(/\s*\n\s*/g, " ").trim(); // run.py reads one line per message
  const attachments = r.attachments ?? [];
  if (!text && !attachments.length && !r.audio_base64) throw new Error("Empty reply.");
  const unknown = attachments.filter((a) => !(a in ATTACHMENTS));
  if (unknown.length) throw new Error(`Unknown attachment: ${unknown.join(", ")}`);

  const sender = "Sam Hughes";
  const chat = CHAT_FILE();
  await fs.mkdir(path.dirname(chat), { recursive: true });
  const saved: string[] = [];
  for (const token of attachments) {
    const src = path.join(PACK, ATTACHMENTS[token]);
    const dest = path.join(LIVE_INBOX, "bank", path.basename(src));
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(src, dest); // a copy: the pack file is never touched
    await fs.appendFile(chat, `‎${chatStamp()} ${sender}: ‎<attached: ${path.basename(dest)}>\n`, "utf8");
    saved.push(path.relative(PACK, dest).split(path.sep).join("/"));
  }
  // Voice note: save the audio like a WhatsApp export does, then transcribe it into transcripts/<stem>.txt, which is
  // where run.py and the UI read voice notes. The words that went into the voice note are only kept in the log.
  let heard: string | null = null;
  let sttNote: string | null = null;
  if (r.audio_base64) {
    const d = new Date();
    const stem = `AUDIO-${d.toISOString().slice(0, 19).replace(/[-:T]/g, "")}`;
    const ext = path.extname(r.audio_name ?? "") || ".ogg";
    const audio = path.join(path.dirname(chat), `${stem}${ext}`);
    await fs.writeFile(audio, Buffer.from(r.audio_base64, "base64"));
    await fs.appendFile(chat, `‎${chatStamp(d)} ${sender}: ‎<attached: ${path.basename(audio)}>\n`, "utf8");
    saved.push(path.relative(PACK, audio).split(path.sep).join("/"));
    const stt = await transcribe(audio);
    sttNote = stt.note;
    if (stt.text) {
      heard = stt.text;
      const tfile = path.join(LIVE_INBOX, "transcripts", `${stem}.txt`);
      await fs.mkdir(path.dirname(tfile), { recursive: true });
      await fs.writeFile(tfile, stt.text, "utf8");
      saved.push(path.relative(PACK, tfile).split(path.sep).join("/"));
      text = ""; // the agent reads the transcript; don't also file the words as a typed message
    }
    // No transcript: Sam's words are filed as a typed message instead (sttNote says why), never as a fake transcript.
  }
  if (text) {
    await fs.appendFile(chat, `${chatStamp()} ${sender}: ${text}\n`, "utf8");
    saved.push(path.relative(PACK, chat).split(path.sep).join("/"));
  }
  const entry = {
    at: now(), client: CLIENT, from: r.from ?? sender, text: r.text ?? "", heard, stt: sttNote, attachments,
    voice: !!r.audio_base64, staged: r.staged ?? true, via: r.via ?? null, saved,
  };
  await fs.appendFile(REPLY_LOG(), JSON.stringify(entry) + "\n", "utf8");
  return entry;
}

/** Sam's latest message and how it arrived, so Fiona reads it before running the agent on it. For a voice note
 *  this is what speech-to-text heard (or, if it couldn't run, the typed fallback and why). */
async function latestClientMessage(chat: string): Promise<{ text?: string; via?: string }> {
  try {
    const log = (await fs.readFile(REPLY_LOG(), "utf8")).trim().split("\n");
    const last = JSON.parse(log.at(-1) ?? "{}");
    const how = [
      last.voice ? (last.heard ? "voice note, transcribed by ElevenLabs" : `voice note, not transcribed (${last.stt})`) : null,
      last.via, last.staged ? "simulated" : null,
    ].filter(Boolean).join(" · ");
    return { text: last.heard ?? last.text ?? undefined, via: how || undefined };
  } catch {
    // no log (e.g. a reply folder filled by hand): fall back to the last line in the chat export
    const lines = (await fs.readFile(chat, "utf8")).split("\n").filter((l) => /^\[[^\]]+\] Sam Hughes: [^‎]/.test(l));
    return { text: lines.at(-1)?.replace(/^\[[^\]]+\] Sam Hughes: /, "").trim() };
  }
}

/** A new run starts a new conversation: old replies must not leak into it. Only ever deletes integration/inbox/. */
async function clearLiveInbox() {
  if (!process.env.N8N_WEBHOOK_URL || !LIVE_INBOX.startsWith(LIVE_INBOX_ROOT + path.sep)) return;
  await fs.rm(LIVE_INBOX, { recursive: true, force: true });
  await fs.rm(REPLY_LOG(), { force: true });
}

// ---------------------------------------------------------------- actions
export function detect() {
  return exclusive(async () => {
    const prev = await loadStore();
    const s: Store = { ...emptyStore(), run: prev.run + 1 };
    await fs.rm(OUT, { recursive: true, force: true });
    await clearLiveInbox();
    await fs.mkdir(OUT, { recursive: true });

    const clientDir = path.join(PACK, "clients", CLIENT);
    const files = await listFiles(clientDir);
    const byFolder = new Map<string, number>();
    for (const f of files) {
      const top = path.relative(clientDir, f).split(path.sep)[0];
      if (top.includes(".")) continue; // PROFILE.md etc.
      byFolder.set(top, (byFolder.get(top) ?? 0) + 1);
    }
    const t0 = now();
    await step(s, {
      at: t0, action: "Read", by: "code",
      detail: `clients/${CLIENT}/ · ${files.length} files · ` +
        ["bank", "sales-invoices", "cis", "receipts", "whatsapp"].map((k) => `${k} ${byFolder.get(k) ?? 0}`).join(", "),
    });

    const { ms } = await runAgent(["detect", "--pack", PACK, "--client", CLIENT, "--out", OUT]);
    const agent = (await readAgent())!;
    s.stage = "chase";
    s.order = agent.items.map((i) => i.id);
    await step(s, { action: "Ran", by: "code", detail: `chase detect · ${agent.items.length} items · ${ms} ms` });

    for (const it of agent.items) {
      const id = displayId(s, it.id);
      addHistory(s, it.id, it.ask === "fiona" ? "flagged for Fiona" : `flagged: ${it.title}`);
      await step(s, {
        action: it.ask === "fiona" ? `To Fiona ${id}` : `Flagged ${id}`,
        detail: it.title,
        by: "code",
        refs: it.evidence.slice(0, 2),
        mark: it.ask === "fiona" ? "fiona" : "flag",
      });
    }
    await scanEmails(s);
    s.pending = draftPending(agent, false);
    await step(s, {
      action: "Drafted",
      by: process.env.GEMINI_API_KEY ? "model" : "code",
      detail: `${s.pending!.itemIds.length} questions to ${agent.message.to.split(" (")[0]} on ${agent.message.channel}` +
        ` · each cites an item`,
    });
    await step(s, { action: "Waiting", detail: "for approval to send", by: "code", mark: "wait" });
    await saveStore(s);
  });
}

async function postToN8n(payload: unknown) {
  const url = process.env.N8N_WEBHOOK_URL;
  if (!url) return "mock";
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (!r.ok) throw new Error(`n8n webhook returned ${r.status}`);
  return "n8n";
}

/** The reviewer's edit replaces the draft text. Logged as a human step so the trace shows who wrote what. */
async function applyEdit(s: Store, text: string) {
  const p = s.pending!;
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) throw new Error("The message can't be empty.");
  if (clean === p.text) return;
  const reverted = clean === p.original;
  p.text = clean;
  p.edited = !reverted;
  await step(s, {
    action: reverted ? "Reverted" : "Edited",
    detail: reverted ? `draft back to the agent's wording · by ${REVIEWER}` : `draft · by ${REVIEWER} · ${clean.split("\n").length} lines`,
    by: "human",
  });
}

export function editDraft(draftId: string, text: string) {
  return exclusive(async () => {
    const s = await loadStore();
    if (!s.pending || s.pending.draftId !== draftId) throw new Error("That draft is no longer waiting for approval.");
    await applyEdit(s, text);
    await saveStore(s);
  });
}

export function approve(draftId: string, text?: string) {
  return exclusive(async () => {
    const s = await loadStore();
    if (!s.pending || s.pending.draftId !== draftId) throw new Error("Nothing waiting for approval with that id.");
    if (typeof text === "string") await applyEdit(s, text); // send exactly what the reviewer sees
    const p = s.pending;
    const at = now();
    await step(s, { at, action: "Approved", detail: `${p.summary}${p.edited ? " (edited)" : ""} · by ${REVIEWER}`, by: "human" });
    const via = await postToN8n({ client: CLIENT, channel: p.channel, to: p.to, text: p.text, items: p.itemIds, approvedBy: REVIEWER, at });
    s.sent.push({ at, text: p.text, to: p.to, channel: p.channel, via, approvedBy: REVIEWER, edited: !!p.edited });
    await step(s, {
      action: "Sent", by: "code",
      detail: via === "n8n" ? `${p.channel} via n8n webhook` : `${p.channel} · mocked, nothing left this machine`,
    });
    for (const id of p.itemIds) addHistory(s, id, `${s.stage === "after_reply" ? "followed up" : "asked"} on ${p.channel} (approved by ${REVIEWER})`, at);
    // Via n8n, Sam answers every message (follow-ups too), so go back to "sent" and offer to read the new reply.
    if (s.stage === "chase" || via === "n8n") s.stage = "sent";
    s.pending = null;
    await saveStore(s);
  });
}

export function reject(draftId: string) {
  return exclusive(async () => {
    const s = await loadStore();
    if (!s.pending || s.pending.draftId !== draftId) throw new Error("Nothing waiting for approval with that id.");
    await step(s, { action: "Rejected", detail: `${s.pending.summary} · by ${REVIEWER}. Nothing sent.`, by: "human" });
    s.pending = null;
    await saveStore(s);
  });
}

export function ingestReply() {
  return exclusive(async () => {
    const s = await loadStore();
    if (s.stage !== "sent" && s.stage !== "after_reply") throw new Error("Send the questions before ingesting a reply.");
    const files = await listFiles(INBOX);
    const hash = await hashFiles(files);

    // Same files again: re-run the agent from the same starting point in a scratch folder and
    // compare. Proves idempotency instead of just claiming it.
    if (s.reply && s.reply.hash === hash) {
      const scratch = path.join(STATE_DIR, "rerun");
      await fs.rm(scratch, { recursive: true, force: true });
      await fs.mkdir(scratch, { recursive: true });
      await fs.copyFile(path.join(OUT, SNAPSHOT_NAME), path.join(scratch, SNAPSHOT_NAME));
      await runAgent(["reply", "--pack", PACK, "--client", CLIENT, "--inbox", INBOX, "--out", scratch]);
      const again = (await readAgent(scratch))!;
      const current = new Set(((await readAgent())?.items ?? []).map((i) => i.id));
      const ids = again.items.map((i) => i.id);
      const rerun = {
        newItems: ids.filter((id) => !current.has(id)).length,
        duplicates: ids.length - new Set(ids).size,
        at: now(),
      };
      s.reply.rerun = rerun;
      await step(s, {
        action: "Re-ran", by: "code",
        detail: `on the same files · ${rerun.newItems} new items, ${rerun.duplicates} duplicates`,
      });
      await saveStore(s);
      return;
    }

    const before = await readAgent();
    const beforeStatus = new Map((before?.items ?? []).map((i) => [i.id, i.status]));
    const { ms } = await runAgent(["reply", "--pack", PACK, "--client", CLIENT, "--inbox", INBOX, "--out", OUT]);
    const agent = (await readAgent())!;
    for (const it of agent.items) if (!s.order.includes(it.id)) s.order.push(it.id);

    const at = now();
    for (const f of agent.inputs) {
      await step(s, { at, action: "Read", detail: f.replace(`this-week/${CLIENT}/`, "this-week/…/"), by: "code", refs: [{ file: f, locator: "file" }] });
    }
    await step(s, { action: "Ran", by: "code", detail: `chase reply · ${ms} ms` });

    s.stage = "after_reply";
    const counts = { cleared: 0, fiona: 0, waiting: 0, newItems: 0 };
    for (const it of agent.items) {
      const id = displayId(s, it.id);
      const was = beforeStatus.get(it.id);
      const ui = uiStatus(s, it);
      if (!was) {
        counts.newItems++;
        if (ui === "needs_fiona") counts.fiona++;
        addHistory(s, it.id, `raised by the reply: ${it.title}`, at);
        await step(s, { action: `New ${id}`, detail: `${it.title}${ui === "needs_fiona" ? " · to Fiona" : ""}`, by: "code", refs: it.evidence.slice(0, 1), mark: ui === "needs_fiona" ? "fiona" : "flag" });
      } else if (was !== it.status && it.status === "resolved") {
        counts.cleared++;
        addHistory(s, it.id, `cleared: ${it.resolution ?? "answered"}`, at);
        await step(s, { action: `Cleared ${id}`, detail: it.resolution ?? it.title, by: "code", refs: it.evidence.slice(-1) });
      } else if (it.status === "needs_fiona") {
        counts.fiona++;
      } else if (it.status === "open") {
        counts.waiting++;
        addHistory(s, it.id, "not mentioned in the reply, still waiting", at);
        await step(s, { action: `Still open ${id}`, detail: "not mentioned in the reply, asking again", by: "code" });
      }
    }
    s.pending = draftPending(agent, true);
    await step(s, { action: "Drafted", by: process.env.GEMINI_API_KEY ? "model" : "code", detail: `follow-up, open items only (${s.pending!.itemIds.length})` });
    await step(s, { action: "Waiting", detail: "for approval to send", by: "code", mark: "wait" });
    s.reply = { at, inputs: agent.inputs, hash, rerun: null, counts, transcript: null };
    await saveStore(s);
  });
}

export function decide(agentId: string, option: string, note: string) {
  return exclusive(async () => {
    const s = await loadStore();
    const agent = await readAgent();
    const it = agent?.items.find((i) => i.id === agentId);
    if (!it) throw new Error("Unknown item.");
    if (it.status !== "needs_fiona") throw new Error("That item isn't waiting for a decision.");
    const at = now();
    s.decisions[agentId] = { itemId: agentId, option, note, by: "Fiona", at, sources: it.evidence };
    addHistory(s, agentId, `Fiona decided: ${option}${note ? ` · "${note}"` : ""}`, at);
    await step(s, { at, action: `Decided ${displayId(s, agentId)}`, detail: `${option} · by Fiona`, by: "human" });
    await fs.appendFile(path.join(STATE_DIR, "decisions.jsonl"), JSON.stringify(s.decisions[agentId]) + "\n");
    await saveStore(s);
  });
}

// ---------------------------------------------------------------- phish-proof (chase/phish.py)
async function countEmails(): Promise<FraudScan["sources"]> {
  const count = async (d: string) => {
    try { return (await fs.readdir(/*turbopackIgnore: true*/ d)).filter((f) => f.endsWith(".eml")).length; } catch { return 0; }
  };
  const under = async (top: string) => {
    let n = 0;
    try {
      for (const c of await fs.readdir(/*turbopackIgnore: true*/ `${PACK}/${top}`)) n += await count(path.join(PACK, top, c, "email"));
    } catch { /* missing */ }
    return n;
  };
  return [
    { label: "firm inbox", n: await count(path.join(PACK, "firm", "inbox")) },
    { label: "client email", n: await under("clients") },
    { label: "this week", n: await under("this-week") },
  ];
}

async function scanEmails(s: Store) {
  const sources = await countEmails();
  const emails = sources.reduce((a, x) => a + x.n, 0);
  try {
    const { ms } = await runAgent(["phish", "--pack", PACK, "--out", OUT]);
    const holds = (await readAgent())?.holds ?? [];
    s.phishError = null;
    s.fraudScan = { at: new Date().toISOString(), scanned: emails, ms, sources };
    await step(s, { action: "Scanned", by: "code", detail: `${emails} emails for payment fraud · ${holds.length} held · ${ms} ms` });
    for (const h of holds) {
      await step(s, { action: "Held", detail: h.title.replace(/^On hold: /, ""), by: "code", refs: h.evidence.slice(0, 1), mark: "fiona" });
    }
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).replace(/^chase agent exited \d+: /, "").replace(/^ERROR: /, "").split("\n")[0];
    s.phishError = why;
    s.fraudScan = null;
    await step(s, { action: "Skipped", by: "code", detail: `email fraud scan: ${why}` });
  }
}

export function verifyHold(id: string, outcome: string, note: string) {
  return exclusive(async () => {
    const s = await loadStore();
    const hold = (await readAgent())?.holds?.find((h) => h.id === id);
    if (!hold) throw new Error("Unknown hold.");
    if (hold.status !== "on_hold") throw new Error("That email has already been checked.");
    const text = [outcome, note].filter(Boolean).join(". ");
    await runAgent(["verify", "--pack", PACK, "--out", OUT, "--id", id, "--by", "Fiona", "--note", text]);
    await step(s, { action: "Released hold", detail: `${hold.title.replace(/^On hold: /, "")} · ${text} · by Fiona`, by: "human" });
    await saveStore(s);
  });
}

export function reset() {
  return exclusive(async () => {
    await fs.rm(STATE_DIR, { recursive: true, force: true });
    await clearLiveInbox();
  });
}

export { statusWord };
