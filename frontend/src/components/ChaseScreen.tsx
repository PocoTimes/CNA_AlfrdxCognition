"use client";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AppState, Item, Status, TraceStep } from "@/lib/types";
import { AskPanel } from "./AskPanel";
import { FraudRow, FraudView } from "./FraudView";
import { Journey, ToastView, useToast } from "./journey";
import {
  Amount, SourceLink, STATUS_LABEL, StatusMarker, TopBar, fmtDay, fmtTime, shortRef,
} from "./ui";
import { useAppState } from "./useAppState";

type Filter = "all" | "waiting" | "fiona" | "done";
type Tab = "activity" | "draft" | "ask";
const REPLY = "__reply__";
const FRAUD = "__fraud__";
const STEP_DELAY = 0.16; // seconds between trace steps arriving; queue rows follow the same beat

export function ChaseScreen() {
  const { state, busy, error, act } = useAppState();
  const { toast, show, hide } = useToast();
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [tab, setTab] = useState<Tab>("activity");
  const [nudge, setNudge] = useState(0);
  const [edit, setEdit] = useState<{ draftId: string; text: string } | null>(null); // unsaved draft edits

  // Rows animate in once per run, in step with the trace's "Flagged" steps.
  const [settledRun, setSettledRun] = useState<number | null>(null);
  const run = state?.run ?? 0;
  useEffect(() => {
    const t = setTimeout(() => setSettledRun(run), 2000);
    return () => clearTimeout(t);
  }, [run]);
  const freshRun = settledRun !== run;

  // Status changes since the last render: flash the row and show "Asked → Cleared" for a few seconds.
  const statusKey = state ? `${state.run}|` + state.items.map((i) => `${i.agentId}:${i.status}`).join("|") : "";
  const [prev, setPrev] = useState<{ key: string; run: number; map: Record<string, Status> }>({ key: "", run: 0, map: {} });
  const [changed, setChanged] = useState<Record<string, Status>>({});
  if (state && statusKey !== prev.key) {
    const next: Record<string, Status> = {};
    if (prev.run === state.run) {
      for (const i of state.items) if (prev.map[i.agentId] && prev.map[i.agentId] !== i.status) next[i.agentId] = prev.map[i.agentId];
    }
    setPrev({ key: statusKey, run: state.run, map: Object.fromEntries(state.items.map((i) => [i.agentId, i.status])) });
    setChanged(prev.run === state.run ? { ...changed, ...next } : {});
  }
  useEffect(() => {
    if (Object.keys(changed).length === 0) return;
    const t = setTimeout(() => setChanged({}), 4500);
    return () => clearTimeout(t);
  }, [changed]);

  // Derived view state (computed before the loading return so the keyboard hook below can use it).
  const items = state?.items ?? [];
  const shown = items.filter((i) =>
    filter === "all" ? true
      : filter === "waiting" ? ["asked", "not_asked", "partial"].includes(i.status)
      : filter === "fiona" ? i.status === "needs_fiona"
      : i.status === "cleared");
  const hasFraud = !!state && state.stage !== "empty" && (!!state.fraudScan || !!state.phishError) && filter === "all";
  const order = [...(state?.reply && filter === "all" ? [REPLY] : []), ...shown.map((i) => i.id), ...(hasFraud ? [FRAUD] : [])];
  const orderKey = order.join(",");
  const sel = selected ?? (state?.reply ? REPLY : items[0]?.id ?? null);

  // Keyboard: ↑/↓ or j/k move through the queue.
  useEffect(() => {
    const ids = orderKey ? orderKey.split(",") : [];
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector(".drawer")) return; // arrows scroll the open source, not the queue
      const dir = e.key === "ArrowDown" || e.key === "j" ? 1 : e.key === "ArrowUp" || e.key === "k" ? -1 : 0;
      if (!dir || ids.length === 0) return;
      e.preventDefault();
      const i = Math.max(0, ids.indexOf(sel ?? ""));
      setSelected(ids[Math.min(ids.length - 1, Math.max(0, i + dir))]);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [orderKey, sel]);

  if (!state) return <div className="app"><div className="empty">Loading…</div></div>;

  const fionaCount = items.filter((i) => i.status === "needs_fiona").length;
  const counts = {
    all: items.length,
    waiting: items.filter((i) => ["asked", "not_asked", "partial"].includes(i.status)).length,
    fiona: fionaCount,
    done: items.filter((i) => i.status === "cleared").length,
  };
  const showReply = sel === REPLY && !!state.reply;
  const showFraud = sel === FRAUD && hasFraud;
  const current = showReply || showFraud ? null : items.find((i) => i.id === sel) ?? items[0];
  const working = busy === "detect" || busy === "ingest_reply";
  const p0 = state.pending;
  const draftText = p0 ? (edit?.draftId === p0.draftId ? edit.text : p0.text) : "";
  const dirty = !!p0 && draftText !== p0.text;

  // ---------------------------------------------------------------- actions, each confirms what happened
  async function runDetect() {
    if (state!.stage !== "empty" && state!.stage !== "chase" &&
      !window.confirm("Start a new run? This clears what's been sent, the reply and Fiona's decisions for this demo.")) return;
    setSelected(null); setFilter("all"); setTab("activity");
    const s = await act({ type: "detect" });
    if (s) {
      const sam = s.items.filter((i) => i.ask === "client").length;
      const held = s.holds.filter((h) => h.status === "on_hold").length;
      show({
        text: `Found ${s.items.length} items: ${sam} to ask Sam, ${s.items.length - sam} for Fiona.${held ? ` ${held} email${held === 1 ? "" : "s"} held as possible fraud.` : ""} Nothing is sent until you approve.`,
        action: { label: "Review draft", onClick: reviewDraft },
      });
    }
  }
  function reviewDraft() {
    setTab("draft");
    setNudge((n) => n + 1);
  }
  async function approve() {
    const p = state!.pending!;
    const follow = state!.stage === "after_reply";
    // Unsaved edits are saved and sent in the same step, so what's on screen is what goes out.
    const s = await act({ type: "approve", draftId: p.draftId, text: dirty ? draftText : undefined });
    if (s) {
      const edited = s.sent.at(-1)?.edited;
      setEdit(null);
      setTab("activity");
      show({ text: `${follow ? "Follow-up" : `${p.itemIds.length} questions`}${edited ? " (your edit)" : ""} sent to ${p.to.split(" (")[0]} on ${p.channel}${s.sendVia === "mock" ? " (mocked)" : ""}.` });
    }
  }
  async function rejectDraft() {
    const s = await act({ type: "reject", draftId: state!.pending!.draftId });
    if (s) { setEdit(null); show({ text: "Draft rejected. Nothing was sent." }); }
  }
  async function saveEdit(text = draftText) {
    const s = await act({ type: "edit_draft", draftId: state!.pending!.draftId, text });
    if (s) {
      setEdit(null);
      show({ text: text === s.pending?.original ? "Back to the agent's draft." : "Edits saved. This is what will be sent when you approve." });
    }
  }
  async function readReply() {
    const hadReply = !!state!.reply;
    const s = await act({ type: "ingest_reply" });
    if (!s?.reply) return;
    setTab("activity");
    if (hadReply && s.reply.rerun) {
      show({ text: `Re-read the same files: ${s.reply.rerun.newItems} new items, ${s.reply.rerun.duplicates} duplicates.` });
    } else {
      setSelected(REPLY); setFilter("all");
      const c = s.reply.counts;
      show({
        text: `Reply read: ${c.cleared} cleared, ${c.waiting} still waiting, ${c.fiona} for Fiona${c.newItems ? ` (${c.newItems} new)` : ""}.`,
        action: c.fiona ? { label: "Open decisions", href: "/decisions" } : undefined,
      });
    }
  }

  return (
    <div className="app">
      <TopBar active="chase" decisions={fionaCount + state.holds.filter((h) => h.status === "on_hold").length} who="TM" onReset={state.stage !== "empty" ? () => { setSelected(null); setFilter("all"); act({ type: "reset" }); } : undefined} />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="body">
        <div className="workspace">
          <div className="pagehead">
            <div className="grow">
              <div className="crumb">Clients / Hughes Build &amp; Renovate</div>
              <h1>Hughes Build &amp; Renovate</h1>
              <div className="subhead num">
                Sam Hughes · VAT and CIS · Sep to Nov 2026{state.client.asOf ? ` · records to ${state.client.asOf}` : ""}
              </div>
            </div>
            {state.stage !== "empty" && (
              <button className="btn btn-tertiary" disabled={!!busy} onClick={runDetect}>Start new run</button>
            )}
          </div>
          <Journey state={state} />
          <div className={`progress ${working ? "on" : ""}`} aria-hidden />

          {state.stage === "empty" ? (
            <Onboarding busy={busy === "detect"} onRun={runDetect} />
          ) : (
            <>
              <NextBar state={state} busy={busy} fionaCount={fionaCount} onReviewDraft={reviewDraft} onReadReply={readReply} onRun={runDetect} />
              {state.reply && <ReplyBanner state={state} busy={!!busy} onRerun={readReply} />}
              <div className="cols">
                <section className="queue" aria-label="Items">
                  {state.reply ? (
                    <div className="tabs" role="tablist" aria-label="Filter items">
                      {(["all", "waiting", "fiona", "done"] as Filter[]).map((f) => (
                        <button key={f} role="tab" aria-selected={filter === f} className={`tab ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
                          {{ all: "All", waiting: "Waiting", fiona: "Fiona", done: "Done" }[f]} <span className="num">{counts[f]}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="queuehead">
                      Items <span className="num muted">{items.length}</span>
                      <span className="grow" />
                      <span className="meta" title="Move through the queue"><span className="kbd">↑</span> <span className="kbd">↓</span></span>
                    </div>
                  )}
                  {state.reply && filter === "all" && (
                    <button className={`row enter ${showReply ? "sel" : ""}`} onClick={() => setSelected(REPLY)}>
                      <span className="mk mk-asked" style={{ borderStyle: "dashed" }} aria-hidden />
                      <span className="t">Reply from Sam</span>
                      <span className="num ref">{state.reply.transcript ? `${state.reply.transcript.lines.length} lines` : ""}</span>
                      <span className="num ref r">voice note + bank file · {fmtDay(state.reply.at)}</span>
                    </button>
                  )}
                  {shown.map((it, idx) => (
                    <ItemRow
                      key={`${state.run}:${it.agentId}`}
                      item={it}
                      selected={!showReply && !showFraud && current?.agentId === it.agentId}
                      onSelect={() => setSelected(it.id)}
                      from={changed[it.agentId]}
                      enterDelay={freshRun && !state.reply ? (2 + idx) * STEP_DELAY : null}
                    />
                  ))}
                  {shown.length === 0 && <div className="empty">Nothing here.</div>}
                  {hasFraud && (
                    <FraudRow state={state} selected={showFraud} onSelect={() => setSelected(FRAUD)} />
                  )}
                </section>
                <section className="detail" aria-live="polite">
                  <div key={showReply ? REPLY : showFraud ? FRAUD : current?.agentId} className="fadein" style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                    {showFraud ? <FraudView state={state} /> : showReply ? <ReplyView state={state} onPick={(id) => { setFilter("all"); setSelected(id); }} /> : current ? <ItemDetail item={current} /> : null}
                  </div>
                </section>
              </div>
            </>
          )}
        </div>

        <AgentPanel state={state} tab={tab} setTab={setTab} busy={busy} nudge={nudge}
          onApprove={approve} onReject={rejectDraft} openDraft={() => setTab("draft")}
          draft={{
            text: draftText, dirty,
            onChange: (text) => p0 && setEdit({ draftId: p0.draftId, text }),
            onSave: () => saveEdit(),
            onDiscard: () => setEdit(null),
            onRevert: () => p0 && saveEdit(p0.original),
          }} />
      </div>
      <ToastView toast={toast} hide={hide} />
    </div>
  );
}

// ---------------------------------------------------------------- journey surfaces
function Onboarding({ busy, onRun }: { busy: boolean; onRun: () => void }) {
  return (
    <div className="onboard">
      <div>
        <h2 style={{ marginTop: 0 }}>Chase Sam for what&apos;s missing</h2>
        <p className="prose muted" style={{ marginTop: 6 }}>The agent reads everything on file for Sep to Nov and drafts one short message. You stay in control of what gets sent.</p>
      </div>
      <ol>
        <li style={{ animationDelay: "0s" }}><strong>1 · Find gaps</strong>Bank, invoices, CIS statements, receipts and WhatsApp in <span className="num">clients/hughes/</span>, checked in code.</li>
        <li style={{ animationDelay: ".08s" }}><strong>2 · Ask Sam</strong>One message, every question tied to a record. Sent only when you approve.</li>
        <li style={{ animationDelay: ".16s" }}><strong>3 · Read the reply</strong>Voice notes and files update each item. Anything that&apos;s a judgement goes to Fiona.</li>
      </ol>
      <div>
        <button className="btn btn-primary" disabled={busy} onClick={onRun}>{busy ? "Reading Sam's records…" : "Run chase agent"}</button>
      </div>
    </div>
  );
}

function NextBar({ state, busy, fionaCount, onReviewDraft, onReadReply, onRun }: {
  state: AppState; busy: string | null; fionaCount: number;
  onReviewDraft: () => void; onReadReply: () => void; onRun: () => void;
}) {
  const p = state.pending;
  const waiting = state.items.filter((i) => i.status === "asked");
  const held = state.holds.filter((h) => h.status === "on_hold").length;
  let body: React.ReactNode;
  let action: React.ReactNode = null;

  if (busy === "detect") {
    body = <><strong>Reading Sam&apos;s records…</strong> Steps appear on the right as the agent takes them.</>;
  } else if (busy === "ingest_reply") {
    body = <><strong>Reading Sam&apos;s reply…</strong> Matching what he said against the records.</>;
  } else if (state.stage === "chase" && p) {
    body = <><strong>Draft ready.</strong> {p.itemIds.length} questions for Sam, each tied to an item below. Read it, then approve or reject.</>;
    action = <button className="btn btn-primary" onClick={onReviewDraft}>Review draft</button>;
  } else if (state.stage === "chase") {
    body = <><strong>Draft rejected.</strong> Nothing was sent. Start a new run to draft again.</>;
    action = <button className="btn btn-secondary" disabled={!!busy} onClick={onRun}>Start new run</button>;
  } else if (state.stage === "sent") {
    body = (
      <><strong>Sam replied</strong> on WhatsApp
        <span className="chips">
          {state.inbox.map((f) => (
            <SourceLink key={f.file} src={{ file: f.file, locator: "file" }} className="chip">{f.kind}</SourceLink>
          ))}
        </span>
        <VoicePlayer state={state} />
        {state.inbox.filter((f) => f.text).map((f) => (
          <span key={f.file} style={{ display: "block", marginTop: 6 }}>
            &ldquo;{f.text}&rdquo;{f.via && <span className="muted"> · {f.via}</span>}
          </span>
        ))}
      </>
    );
    action = <button className="btn btn-primary" disabled={!!busy} onClick={onReadReply}>Read Sam&apos;s reply</button>;
  } else if (p) {
    body = <><strong>Follow-up ready.</strong> Only what&apos;s still open: {p.itemIds.length} question{p.itemIds.length === 1 ? "" : "s"}. Cleared items get a thank-you line.</>;
    action = <button className="btn btn-primary" onClick={onReviewDraft}>Review follow-up</button>;
  } else if (fionaCount > 0 || held > 0) {
    body = (
      <>
        {fionaCount > 0 && <><strong>{fionaCount} item{fionaCount === 1 ? "" : "s"} need Fiona.</strong> The agent can&apos;t settle these from the records or Sam&apos;s answers, so it stops here. </>}
        {held > 0 && <><strong>{held} payment request{held === 1 ? "" : "s"} on hold</strong> as possible fraud, until Fiona checks {held === 1 ? "it" : "them"}.</>}
      </>
    );
    action = <Link className="btn btn-primary" href="/decisions">Hand to Fiona</Link>;
  } else {
    body = <><strong>All settled for now.</strong> {waiting.length ? `Waiting on Sam for ${waiting.map((i) => i.id).join(", ")}.` : "Nothing outstanding."}</>;
  }
  return (
    <div className="nextbar" key={`${state.stage}-${!!p}-${busy}`}>
      <div className="what">{body}</div>
      {action}
    </div>
  );
}

function ItemRow({ item, selected, onSelect, from, enterDelay }: {
  item: Item; selected: boolean; onSelect: () => void; from?: Status; enterDelay: number | null;
}) {
  const ref = item.evidence[0];
  const tail = item.decision ? "Decided by Fiona" : item.status === "needs_fiona" ? "Fiona" : STATUS_LABEL[item.status];
  return (
    <button
      className={`row ${selected ? "sel" : ""} ${item.status === "cleared" ? "done" : ""} ${from ? "changed" : ""} ${enterDelay !== null ? "enter" : ""}`}
      style={enterDelay !== null ? { animationDelay: `${enterDelay}s` } : undefined}
      onClick={onSelect}
      aria-current={selected}
    >
      <StatusMarker status={item.status} />
      <span className="t">{item.title}</span>
      <span className="num amt">{item.amount === null ? "" : <Amount value={item.amount} />}</span>
      <span className="num ref r">
        {item.id} · {ref ? shortRef(ref) : "no source"} ·{" "}
        {from ? <span className="chg-tag">{STATUS_LABEL[from]} → {tail}</span> : item.isNew ? <span className="chg-tag">New · {tail}</span> : tail}
      </span>
    </button>
  );
}

function ItemDetail({ item }: { item: Item }) {
  const head = item.decision ? "DECIDED BY FIONA" : item.status === "needs_fiona" ? "NEEDS FIONA" : STATUS_LABEL[item.status].toUpperCase();
  return (
    <>
      <div>
        <div className="kicker num">{item.id} · {head}{item.isNew ? " · RAISED BY THE REPLY" : ""}</div>
        <h2>{item.title}</h2>
        <div className="subhead num" style={{ marginTop: 8 }}>
          {item.amount !== null && <>£<Amount value={item.amount} source={item.evidence[0]} /> · </>}
          {item.date && <>{item.date} · </>}
          {item.evidence.length} source{item.evidence.length === 1 ? "" : "s"}
        </div>
      </div>

      <div>
        <div className="section-label">{item.ask === "fiona" ? "Why this is Fiona's call" : "What we ask Sam"}</div>
        <p className="prose">{item.question}</p>
        {item.status === "needs_fiona" && (
          <p style={{ marginTop: 12 }}><Link className="btn btn-secondary" href={`/decisions?item=${item.id}`}>Open in Decisions</Link></p>
        )}
      </div>

      {item.answer && (
        <div>
          <div className="section-label">Sam said · <SourceLink src={item.answer.source} /></div>
          <div className="quote">“{item.answer.text}”</div>
        </div>
      )}
      {item.resolution && (
        <div>
          <div className="section-label">What the agent checked · in code</div>
          <p className="prose">{item.resolution}</p>
        </div>
      )}
      {item.decision && (
        <div>
          <div className="section-label">Fiona decided · {fmtDay(item.decision.at)}</div>
          <p className="prose">{item.decision.option}{item.decision.note ? `. “${item.decision.note}”` : ""}</p>
        </div>
      )}

      <div>
        <div className="section-label">Evidence · click any source to open it at the cited row</div>
        <table className="ev">
          <tbody>
            {item.evidence.map((e, i) => (
              <tr key={i}>
                <td>{e.note ?? ""}</td>
                <td className="ex num">{e.excerpt?.replace(/\s{3,}/g, "  ")}</td>
                <td className="src"><SourceLink src={e} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {item.history.length > 0 && (
        <div>
          <div className="section-label">History</div>
          <ol className="hist num">
            {item.history.map((h, i) => <li key={i}>{fmtDay(h.at)} · {h.text}</li>)}
          </ol>
        </div>
      )}
    </>
  );
}

function ReplyBanner({ state, busy, onRerun }: { state: AppState; busy: boolean; onRerun: () => void }) {
  const r = state.reply!;
  const c = r.counts;
  return (
    <div className="banner">
      <strong>Reply read</strong>
      <span className="num muted">{r.inputs.length} files from this-week/hughes</span>
      <span className="num">
        {c.cleared} cleared · {c.fiona} to Fiona · {c.waiting} still waiting{c.newItems ? ` · ${c.newItems} new` : ""}
      </span>
      <div className="grow" />
      {r.rerun && (
        <span className="num fadein" role="status" key={r.rerun.at}>Re-run on same files: {r.rerun.newItems} new items, {r.rerun.duplicates} duplicates</span>
      )}
      <button className="linkbtn" disabled={busy} onClick={onRerun} title="Read the same files again to show nothing is added twice">
        {r.rerun ? "Run again" : "Re-run on same files"}
      </button>
    </div>
  );
}

/** Sam's voice note itself, playable in place (Ogg Opus, as WhatsApp and ElevenLabs send it). */
function VoicePlayer({ state }: { state: AppState }) {
  const audio = state.inbox.find((f) => f.kind === "Listen");
  if (!audio) return null;
  return <audio className="voice" controls preload="metadata" src={`/api/source?file=${encodeURIComponent(audio.file)}`} />;
}

function ReplyView({ state, onPick }: { state: AppState; onPick: (id: string) => void }) {
  const r = state.reply!;
  const t = r.transcript;
  const word: Record<Status, string> = { not_asked: "not asked", asked: "still asked", partial: "partial", needs_fiona: "to Fiona", cleared: "cleared" };
  const open = state.items.filter((i) => i.status === "asked" || i.status === "not_asked");
  return (
    <>
      <div>
        <div className="kicker">REPLY</div>
        <h2>Voice note from Sam</h2>
        <VoicePlayer state={state} />
        {t && <div className="subhead"><SourceLink src={{ file: t.file, locator: "voice note transcript" }}>transcript</SourceLink> · each line shows the item it changed</div>}
      </div>
      {t ? (
        <div>
          {t.lines.map((l, i) => (
            <div key={l.n} className={`tline enter ${l.changes?.to === "needs_fiona" ? "hl" : ""}`} style={{ animationDelay: `${i * 0.06}s` }}>
              <span className="n num">{l.n}</span>
              <span>{l.text}</span>
              <span className="chg num">
                {l.changes && (
                  <button className="linkbtn" onClick={() => onPick(l.changes!.item)} title="Open this item">
                    {l.changes.item} · {word[l.changes.to]} →
                  </button>
                )}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="prose muted">No transcript in this reply.</p>
      )}
      {open.length > 0 && (
        <div>
          <div className="section-label">Not covered by the reply</div>
          <p className="prose">
            {open.map((i) => `${i.id} ${i.title}`).join("; ")}. The follow-up asks again, open items only.
          </p>
        </div>
      )}
      <div>
        <div className="section-label">Also read</div>
        <ul className="hist">
          {r.inputs.filter((f) => f !== t?.file).map((f) => (
            <li key={f}><SourceLink src={{ file: f, locator: "file" }}>{f}</SourceLink></li>
          ))}
        </ul>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- agent panel
type DraftEdit = { text: string; dirty: boolean; onChange: (t: string) => void; onSave: () => void; onDiscard: () => void; onRevert: () => void };

function AgentPanel({ state, tab, setTab, busy, nudge, onApprove, onReject, openDraft, draft }: {
  state: AppState; tab: Tab; setTab: (t: Tab) => void; busy: string | null; nudge: number;
  onApprove: () => void; onReject: () => void; openDraft: () => void; draft: DraftEdit;
}) {
  const lastAt = state.trace.at(-1)?.at;
  const working = busy === "detect" || busy === "ingest_reply";
  const live = working || !!state.pending;
  const exportHref = useMemo(
    () => `data:application/x-ndjson;charset=utf-8,${encodeURIComponent(state.trace.map((s) => JSON.stringify(s)).join("\n"))}`,
    [state.trace],
  );
  return (
    <aside className="agent" aria-label="Agent">
      <div className="agenthead">
        <span className={`dot ${live ? "live" : "idle"}`} aria-hidden />
        <span style={{ fontSize: 13, fontWeight: 600 }}>Agent</span>
        <span className="num meta">
          {working ? "working…" : state.pending ? "waiting for you" : state.run ? `run ${state.run}` : "idle"}
          {lastAt && !working ? ` · ${fmtTime(lastAt).slice(0, 5)}` : ""}
        </span>
        <div className="grow" />
        {state.trace.length > 0 && <a href={exportHref} download={`trace-run-${state.run}.jsonl`} className="meta" style={{ color: "#525252" }}>Export trace</a>}
      </div>
      <div className="tabs" role="tablist" aria-label="Agent views">
        {(["activity", "draft", "ask"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={`tab ${tab === t ? "on" : ""}`} onClick={() => setTab(t)}>
            {{ activity: "Activity", draft: "Draft", ask: "Ask" }[t]}
            {t === "draft" && state.pending && <span className="dot" style={{ display: "inline-block", marginLeft: 6, verticalAlign: "middle" }} aria-label="draft waiting" />}
          </button>
        ))}
      </div>
      <div className="tabbody">
        {tab === "activity" && <Trace steps={state.trace} pending={!!state.pending} running={working} />}
        {tab === "draft" && <Draft state={state} draft={draft} busy={busy} />}
        {tab === "ask" && <AskPanel state={state} />}
      </div>
      <ApprovalCard state={state} busy={busy} nudge={nudge} onApprove={onApprove} onReject={onReject} openDraft={openDraft} showPreview={tab !== "draft"} draft={draft} />
    </aside>
  );
}

function Trace({ steps, pending, running }: { steps: TraceStep[]; pending: boolean; running: boolean }) {
  // Only steps that arrived since the last render animate in (not the whole trace on every tab switch).
  const [seen, setSeen] = useState({ len: steps.length, firstNew: steps.length });
  if (steps.length !== seen.len) setSeen({ len: steps.length, firstNew: steps.length < seen.len ? 0 : seen.len });
  const firstNew = steps.length !== seen.len ? (steps.length < seen.len ? 0 : seen.len) : seen.firstNew;
  const listRef = useRef<HTMLOListElement>(null);
  // Jump to the end on open and while the agent works; new steps then scroll into view one by one as they land.
  useEffect(() => {
    const box = listRef.current?.parentElement;
    box?.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
  }, [running]);
  const follow = (e: React.AnimationEvent<HTMLLIElement>) => {
    if (e.target === e.currentTarget) e.currentTarget.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  if (steps.length === 0 && !running)
    return <div className="empty">Nothing yet. Every step the agent takes shows here, with the file and row it came from.</div>;
  return (
    <ol className="trace" ref={listRef}>
      {steps.map((s, i) => {
        const last = i === steps.length - 1;
        const isLive = last && !running && pending && s.mark === "wait";
        const node = s.mark === "fiona" ? "sq" : s.by === "code" && !s.mark ? "" : "solid";
        const fresh = i >= firstNew;
        // The step before a new batch grows its line down to the first new step.
        const joins = i === firstNew - 1;
        const d = fresh ? Math.min((i - firstNew) * STEP_DELAY, 3.6) : -0.06;
        return (
          <li key={i} onAnimationStart={fresh ? follow : undefined}
            className={`step ${fresh ? "anim" : ""}`} style={fresh || joins ? ({ "--d": `${d}s` } as React.CSSProperties) : undefined}>
            <span className="time num">{fmtTime(s.at)}</span>
            <span className="rail">
              <span className={`node ${node} ${isLive ? "live" : ""}`} />
              {(!last || running) && <span className={`line ${fresh || joins ? "grow" : ""}`} />}
            </span>
            <div className="what">
              <span className="verb">{s.action}</span> {s.detail}
              <span className="muted" style={{ fontSize: 12 }}> · {s.by === "code" ? "in code" : s.by === "model" ? "model" : "you"}</span>
              {s.refs && s.refs.length > 0 && (
                <div className="sub">
                  {s.refs.map((r, j) => (
                    <span key={j}>{j > 0 && " · "}<SourceLink src={r} /></span>
                  ))}
                </div>
              )}
            </div>
          </li>
        );
      })}
      {running && (
        <li className="step anim">
          <span className="time num">now</span>
          <span className="rail"><span className="node solid live" /></span>
          <div className="what muted">Working…</div>
        </li>
      )}
    </ol>
  );
}

function Draft({ state, draft, busy }: { state: AppState; draft: DraftEdit; busy: string | null }) {
  const p = state.pending;
  const last = state.sent.at(-1);
  if (!p && !last) return <div className="empty">No draft yet.</div>;
  const lines = draft.text.split("\n").length;
  return (
    <div className="draft fadein">
      {p ? (
        <>
          <div className="meta num">To {p.to} · {p.channel} · {p.itemIds.length} question{p.itemIds.length === 1 ? "" : "s"} · waiting for approval</div>
          <label htmlFor="draft-editor" className="sr">Message to {p.to}</label>
          <textarea
            id="draft-editor"
            className="msg editor"
            value={draft.text}
            rows={Math.min(22, Math.max(8, lines + 1))}
            spellCheck
            onChange={(e) => draft.onChange(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); if (draft.dirty) draft.onSave(); }
              if (e.key === "Escape" && draft.dirty) { e.preventDefault(); draft.onDiscard(); }
            }}
          />
          <div className="editbar">
            {draft.dirty ? (
              <>
                <span className="meta"><span className="dot" style={{ display: "inline-block", marginRight: 6 }} aria-hidden />Unsaved changes</span>
                <span className="grow" />
                <button className="btn btn-tertiary" disabled={!!busy} onClick={draft.onDiscard}>Discard <span className="kbd">esc</span></button>
                <button className="btn btn-secondary" disabled={!!busy || !draft.text.trim()} onClick={draft.onSave}>Save <span className="kbd">⌘S</span></button>
              </>
            ) : p.edited ? (
              <>
                <span className="meta">Edited by you. This is what will be sent.</span>
                <span className="grow" />
                <button className="linkbtn" disabled={!!busy} onClick={draft.onRevert}>Revert to agent&apos;s draft</button>
              </>
            ) : (
              <span className="meta">Agent&apos;s draft. Click into it to change the wording before you approve.</span>
            )}
          </div>
          <div className="meta">Built from open items only; each question comes from an item in the queue. {state.modelPolish ? "Wording polished by a model, figures from code." : "Wording and figures from code."}</div>
        </>
      ) : (
        <>
          <div className="meta num">Sent {fmtDay(last!.at)} to {last!.to} · {last!.channel} · approved by {last!.approvedBy}{last!.edited ? " · edited by you" : ""}</div>
          <div className="msg">{last!.text}</div>
        </>
      )}
      <div className="meta">{state.sendVia === "n8n" ? "Sending goes through the n8n webhook." : "Mocked: sending is simulated, nothing leaves this machine."}</div>
    </div>
  );
}

function ApprovalCard({ state, busy, nudge, onApprove, onReject, openDraft, showPreview, draft }: {
  state: AppState; busy: string | null; nudge: number; onApprove: () => void; onReject: () => void; openDraft: () => void; showPreview: boolean; draft: DraftEdit;
}) {
  const p = state.pending;
  const last = state.sent.at(-1);
  return (
    <div className={`approval ${p ? (nudge ? "nudge" : "arrive") : ""}`} key={p ? `${p.draftId}-${nudge}` : "none"}>
      <div className="meta" style={{ display: "flex", justifyContent: "space-between" }}>
        <span>Needs your approval</span>
        <span className="num">{p ? "1 pending" : "0 pending"}</span>
      </div>
      {p ? (
        <>
          <div style={{ fontSize: 14, fontWeight: 500 }}>
            {p.summary}
            {(p.edited || draft.dirty) && <span className="meta" style={{ fontWeight: 400 }}> · {draft.dirty ? "unsaved edits" : "edited by you"}</span>}
          </div>
          {showPreview && <div className="preview">{draft.text}</div>}
          <div className="acts">
            <button className="btn btn-primary" style={{ flexGrow: 1 }} disabled={!!busy || !draft.text.trim()} onClick={onApprove}>
              {busy === "approve" ? "Sending…" : `${draft.dirty ? "Save and send" : "Approve and send"}${state.sendVia === "mock" ? " (mocked)" : ""}`}
            </button>
            {showPreview && <button className="btn btn-secondary" onClick={openDraft}>View draft</button>}
            <button className="btn btn-tertiary" disabled={!!busy} onClick={onReject}>Reject</button>
          </div>
        </>
      ) : last ? (
        <div className="meta num" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="mk mk-cleared" aria-hidden style={{ color: "var(--ink)" }}>✓</span>
          Last sent {fmtDay(last.at)} to {last.to.split(" (")[0]}, approved by {last.approvedBy}{last.via === "mock" ? " (mocked)" : ""}
        </div>
      ) : (
        <div className="meta">Nothing is sent or changed without approval here.</div>
      )}
    </div>
  );
}
