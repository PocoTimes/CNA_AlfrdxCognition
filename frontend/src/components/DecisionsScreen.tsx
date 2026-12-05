"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Hold, Item } from "@/lib/types";
import { ToastView, useToast } from "./journey";
import { SourceLink, TopBar, fmtDay, money } from "./ui";
import { useAppState } from "./useAppState";

// Options per kind of decision. These are Fiona's choices; the agent never picks one.
const OPTIONS: Record<string, { label: string; primary?: boolean }[]> = {
  cis_rate: [
    { label: "Ask Brixmoor to re-verify with HMRC", primary: true },
    { label: "Accept 30% figures for now" },
    { label: "Hold until HMRC confirms" },
  ],
  new_bank_account: [
    { label: "Add account to Sam's books", primary: true },
    { label: "Ask Sam what else goes into it" },
    { label: "Hold" },
  ],
};
const DEFAULT_OPTIONS = [{ label: "Accept", primary: true }, { label: "Ask Sam" }, { label: "Hold" }];

export function DecisionsScreen() {
  const { state, busy, error, act } = useAppState();
  const { toast, show, hide } = useToast();
  const params = useSearchParams();
  const [picked, setPicked] = useState<string | null>(params.get("item"));
  const [note, setNote] = useState("");

  if (!state) return <div className="app"><div className="empty">Loading…</div></div>;

  const waiting = state.items.filter((i) => i.status === "needs_fiona");
  const decided = state.items.filter((i) => i.decision);
  const held = state.holds.filter((h) => h.status === "on_hold");
  const released = state.holds.filter((h) => h.status === "verified");
  const all = [...waiting, ...decided];
  const openCount = held.length + waiting.length;
  const doneCount = released.length + decided.length;
  // An explicit pick wins; otherwise the next thing waiting, held payments first (riskiest).
  const pickedHold = state.holds.find((h) => h.id === picked) ?? null;
  const current = pickedHold ? null : all.find((i) => i.id === picked) ?? (held.length ? null : waiting[0]) ?? null;
  const currentHold = pickedHold ?? (!current ? held[0] ?? null : null);

  function nextOpen(s: typeof state) {
    const h = s!.holds.find((x) => x.status === "on_hold");
    const i = s!.items.find((x) => x.status === "needs_fiona");
    return { id: h?.id ?? i?.id ?? null, left: s!.holds.filter((x) => x.status === "on_hold").length + s!.items.filter((x) => x.status === "needs_fiona").length };
  }

  async function decide(it: (typeof all)[number], option: string) {
    const s = await act({ type: "decide", itemId: it.agentId, option, note });
    if (!s) return;
    setNote("");
    const n = nextOpen(s);
    setPicked(n.id); // move on to the next decision
    show({ text: n.left ? `Saved: ${option}. ${n.left} left.` : `Saved: ${option}. That was the last one.` });
  }

  async function release(h: Hold, outcome: string) {
    const s = await act({ type: "verify_hold", id: h.id, outcome, note });
    if (!s) return;
    setNote("");
    const n = nextOpen(s);
    setPicked(n.id);
    show({ text: n.left ? `Hold released: ${outcome}. ${n.left} left.` : `Hold released: ${outcome}. That was the last one.` });
  }

  return (
    <div className="app">
      <TopBar active="decisions" decisions={openCount} who="FK" />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="body">
        <nav className="dnav" aria-label="Decisions waiting">
          {held.length > 0 && (
            <>
              <div className="queuehead">Payments on hold <span className="num muted">{held.length}</span><span className="grow" /><span className="meta">possible fraud</span></div>
              {held.map((h) => <HoldRow key={h.id} h={h} selected={currentHold?.id === h.id} onSelect={() => setPicked(h.id)} />)}
            </>
          )}
          <div className="queuehead" style={held.length ? { borderTop: "1px solid var(--line)" } : undefined}>Waiting for you <span className="num muted">{waiting.length}</span><span className="grow" /><span className="meta num">{doneCount} of {openCount + doneCount} done</span></div>
          {waiting.map((it) => <DecisionRow key={it.agentId} it={it} selected={current?.agentId === it.agentId} onSelect={() => setPicked(it.id)} />)}
          {doneCount > 0 && <div className="queuehead" style={{ borderTop: "1px solid var(--line)" }}>Decided <span className="num muted">{doneCount}</span></div>}
          {released.map((h) => <HoldRow key={h.id} h={h} selected={currentHold?.id === h.id} onSelect={() => setPicked(h.id)} />)}
          {decided.map((it) => <DecisionRow key={it.agentId} it={it} selected={current?.agentId === it.agentId} onSelect={() => setPicked(it.id)} />)}
          {state.phishError && <div className="meta" style={{ padding: "14px 20px", borderTop: "1px solid var(--line)" }}>Email fraud scan didn&apos;t run: {state.phishError}</div>}
        </nav>
        <main className="dmain">
          {currentHold ? (
            <div key={currentHold.id} className="fadein" style={{ display: "flex", flexDirection: "column", gap: 28 }}>
              <HoldView h={currentHold} busy={!!busy} note={note} setNote={setNote} onRelease={(o) => release(currentHold, o)} />
            </div>
          ) : !current ? (
            doneCount > 0 ? (
              <div className="done-state">
                <span className="big" aria-hidden>✓</span>
                <h1 style={{ marginTop: 0 }}>All decisions made</h1>
                <ul className="hist num" style={{ fontSize: 13 }}>
                  {released.map((h) => <li key={h.id}>{h.title.replace(/^On hold: /, "")} → <strong style={{ fontWeight: 500, color: "var(--ink)" }}>{h.resolution}</strong></li>)}
                  {decided.map((i) => <li key={i.agentId}>{i.id} · {i.title} → <strong style={{ fontWeight: 500, color: "var(--ink)" }}>{i.decision!.option}</strong></li>)}
                </ul>
                <p className="meta">Logged with your name, time and sources in .agent-state/decisions.jsonl.</p>
                <Link className="btn btn-primary" href="/">Back to Chase</Link>
              </div>
            ) : (
              <div className="empty" style={{ padding: 0 }}>
                Nothing waiting. Items the agent can&apos;t settle from the records or Sam&apos;s answers land here. <Link href="/">Back to Chase</Link>
              </div>
            )
          ) : (
            <div key={current.agentId} className="fadein" style={{ display: "flex", flexDirection: "column", gap: 28 }}>
              <Decision it={current} busy={!!busy} note={note} setNote={setNote} onDecide={(option) => decide(current, option)} />
            </div>
          )}
        </main>
      </div>
      <ToastView toast={toast} hide={hide} />
    </div>
  );
}

function DecisionRow({ it, selected, onSelect }: { it: Item; selected: boolean; onSelect: () => void }) {
  return (
    <button className={`row ${selected ? "sel" : ""} ${it.decision ? "done" : ""}`} onClick={onSelect} style={{ gridTemplateColumns: "1fr" }}>
      <span className="num ref">Hughes · {it.id}{it.isNew ? " · new from reply" : ""}</span>
      <span className="t">{it.title}</span>
      {it.amount !== null && <span className="num meta">£{money(it.amount)}</span>}
    </button>
  );
}

function Decision({ it, busy, note, setNote, onDecide }: {
  it: Item; busy: boolean; note: string; setNote: (s: string) => void; onDecide: (o: string) => void;
}) {
  const opts = OPTIONS[it.kind] ?? DEFAULT_OPTIONS;
  // Two readings side by side: what the record we're questioning says vs. what we expected / what else says.
  const [a, b] = [it.evidence[0], it.evidence.slice(1)];
  return (
    <>
      <div>
        <div className="crumb"><Link href="/">Hughes Build &amp; Renovate</Link> / Item {it.id}</div>
        <h1 style={{ maxWidth: 760 }}>{it.title}</h1>
        <p className="prose" style={{ marginTop: 10 }}>{it.question}</p>
        <p className="prose muted" style={{ marginTop: 6 }}>The agent hasn&apos;t picked an answer. Nothing is posted until you decide.</p>
      </div>

      <div className="pair">
        <section>
          <div className="section-label">A · The record in question</div>
          {a && (
            <>
              <div className="num" style={{ fontSize: 13, marginBottom: 8 }}>{a.excerpt?.replace(/\s{3,}/g, "  ")}</div>
              <div className="meta">{a.note}</div>
              <div style={{ marginTop: 10 }}><SourceLink src={a} /></div>
            </>
          )}
        </section>
        <section>
          <div className="section-label">B · What the other records say</div>
          <ul className="hist" style={{ gap: 10 }}>
            {b.length === 0 && <li className="muted">No other source.</li>}
            {b.map((e, i) => (
              <li key={i}>
                <div style={{ color: "var(--ink)", fontSize: 13 }}>{e.note}</div>
                <div className="num">{e.excerpt?.replace(/\s{3,}/g, "  ").slice(0, 110)}</div>
                <SourceLink src={e} />
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section>
        <div className="section-label">Your decision</div>
        {it.decision ? (
          <p className="prose"><strong style={{ fontWeight: 500 }}>{it.decision.option}</strong> · {it.decision.by}, {fmtDay(it.decision.at)}{it.decision.note ? ` · “${it.decision.note}”` : ""}</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="choices">
              {opts.map((o) => (
                <button key={o.label} className={`btn ${o.primary ? "btn-primary" : "btn-secondary"}`} disabled={busy} onClick={() => onDecide(o.label)}>{o.label}</button>
              ))}
            </div>
            <label className="field">Note for the file
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Likely verification error at Brixmoor. Confirm before the return." />
            </label>
            <p className="meta">Saved to .agent-state/decisions.jsonl with your name, the time, the option and every source above.</p>
          </div>
        )}
      </section>

      {it.history.length > 0 && (
        <section>
          <div className="section-label">History</div>
          <ol className="hist num">{it.history.map((h, i) => <li key={i}>{fmtDay(h.at)} · {h.text}</li>)}</ol>
        </section>
      )}
    </>
  );
}

// ---------------------------------------------------------------- payment holds (chase/phish.py)
const clientOf = (h: Hold) => h.evidence[0]?.file.match(/^clients\/([^/]+)\//)?.[1] ?? "Firm inbox";
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

function HoldRow({ h, selected, onSelect }: { h: Hold; selected: boolean; onSelect: () => void }) {
  const done = h.status === "verified";
  return (
    <button className={`row ${selected ? "sel" : ""} ${done ? "done" : ""}`} onClick={onSelect} style={{ gridTemplateColumns: "16px 1fr" }}>
      <span className={`mk ${done ? "mk-cleared" : "mk-needs_fiona"}`} aria-label={done ? "Checked" : "On hold"}>{done ? "✓" : ""}</span>
      <span className="num ref">{cap(clientOf(h))} · {done ? "checked" : "on hold"}{h.forwarded_by ? " · forwarded" : ""}</span>
      <span />
      <span className="t">{h.title.replace(/^On hold: /, "").replace(/^"|"$/g, "")}</span>
    </button>
  );
}

function HoldView({ h, busy, note, setNote, onRelease }: {
  h: Hold; busy: boolean; note: string; setNote: (s: string) => void; onRelease: (outcome: string) => void;
}) {
  const [email, ...onFile] = h.evidence;
  const phone = h.question.match(/calling ([\d ]{10,14}\d)/)?.[1];
  return (
    <>
      <div>
        <div className="crumb">{cap(clientOf(h))} / Payment on hold</div>
        <div className="kicker" style={{ marginTop: 10 }}>{h.status === "verified" ? "CHECKED" : "ON HOLD · NOTHING PAID OR CHANGED"}</div>
        <h1 style={{ maxWidth: 760 }}>{h.title.replace(/^On hold: /, "").replace(/^"|"$/g, "")}</h1>
        <p className="prose muted num" style={{ marginTop: 6 }}>{h.date}{h.forwarded_by ? ` · forwarded by ${h.forwarded_by}` : ""}</p>
      </div>

      <section>
        <div className="section-label">What to do</div>
        <p className="prose" style={{ fontWeight: 500 }}>{h.question}</p>
      </section>

      <div className="pair">
        <section>
          <div className="section-label">A · What the email asks for</div>
          {h.requested_change ? (
            <div className="num" style={{ fontSize: 15, fontWeight: 500 }}>Pay to {h.requested_change.sort_code} / {h.requested_change.account_number}</div>
          ) : (
            <div style={{ fontSize: 13 }}>Click a link or send details</div>
          )}
          {email && <div style={{ marginTop: 10 }}><SourceLink src={email}>Open the email</SourceLink></div>}
        </section>
        <section>
          <div className="section-label">B · What&apos;s on file</div>
          {onFile.length ? onFile.map((e, i) => (
            <div key={i} style={{ fontSize: 13 }}>
              {e.note && <div>{cap(e.note)}{phone ? <>: <span className="num" style={{ fontWeight: 500 }}>{phone}</span></> : null}</div>}
              <SourceLink src={e} />
            </div>
          )) : <div className="meta">No genuine document from this sender on file.</div>}
        </section>
      </div>

      <section>
        <div className="section-label">Why the agent held it</div>
        <ul className="hist" style={{ fontSize: 13, color: "var(--ink)", gap: 6 }}>
          {h.reasons.map((r, i) => <li key={i}>· {r}</li>)}
        </ul>
      </section>

      <section>
        <div className="section-label">Your check</div>
        {h.status === "verified" ? (
          <p className="prose">{h.resolution}</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="choices">
              <button className="btn btn-primary" disabled={busy} onClick={() => onRelease("Confirmed fake, reported")}>Confirmed fake, reported</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => onRelease(phone ? `Called ${phone}: genuine` : "Checked with sender: genuine")}>
                {phone ? `Called ${phone}: it's genuine` : "Checked with sender: it's genuine"}
              </button>
            </div>
            <label className="field">How you checked
              <input type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder={phone ? `e.g. called ${phone}, spoke to accounts` : "e.g. reported to phishing@hmrc.gov.uk"} />
            </label>
            <p className="meta">Logged by the agent (run.py verify) with your name and time. The agent never releases a hold itself.</p>
          </div>
        )}
      </section>
    </>
  );
}
