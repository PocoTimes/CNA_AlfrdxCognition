"use client";
import { useEffect, useRef, useState } from "react";
import type { AppState, SourceRef } from "@/lib/types";
import { SourceLink } from "./ui";

type Turn = { q: string; a?: string; refs?: SourceRef[]; error?: string };

/** Starter questions, built from what is on screen so each one has an answer in the records. */
function suggestions(state: AppState): string[] {
  const out = ["What's still outstanding?"];
  const fiona = state.items.find((i) => i.status === "needs_fiona");
  if (fiona) out.push(`Why does "${fiona.title}" need Fiona?`);
  if (state.holds.some((h) => h.status === "on_hold")) out.push("Which payment requests are on hold?");
  const waiting = state.items.find((i) => i.ask === "client" && i.status !== "cleared");
  if (waiting && waiting !== fiona) out.push(`What do we still need for "${waiting.title}"?`);
  return out.slice(0, 3);
}

export function AskPanel({ state }: { state: AppState }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const noRun = state.stage === "empty";
  const off = !state.askEnabled || noRun;

  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [turns, busy]);

  async function ask(question: string) {
    question = question.trim();
    if (!question || busy) return;
    setQ("");
    setBusy(true);
    setTurns((t) => [...t, { q: question }]);
    let next: Partial<Turn>;
    try {
      const r = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }) });
      const data = await r.json();
      next = r.ok ? { a: data.answer, refs: data.refs } : { error: data.error };
    } catch {
      next = { error: "Couldn't reach the app server." };
    }
    setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, ...next } : x)));
    setBusy(false);
  }

  return (
    <div className="draft ask" style={{ minHeight: "100%" }}>
      {!state.askEnabled ? (
        <div className="meta">Ask isn&apos;t connected. Start <code>chase/ask_server.py</code> and set <code>ASK_AGENT_URL</code>. It answers from Sam&apos;s records and can&apos;t send or change anything.</div>
      ) : noRun ? (
        <div className="meta">Run the agent first. Ask answers only from the records it finds.</div>
      ) : turns.length === 0 ? (
        <div className="ask-intro anim">
          <div className="meta">Ask about Sam&apos;s records. Every answer links to the file it came from, and nothing here sends or changes a record.</div>
          <div className="ask-sugg">
            {suggestions(state).map((s) => (
              <button key={s} type="button" className="chip" onClick={() => ask(s)}>{s}</button>
            ))}
          </div>
        </div>
      ) : null}

      {turns.map((t, i) => (
        <div key={i} className="ask-turn">
          <div className="ask-q anim">{t.q}</div>
          {t.a !== undefined && (
            <div className="ask-a anim">
              {t.a || "No answer."}
              {t.refs && t.refs.length > 0 && (
                <div className="ref ask-refs">{t.refs.map((r, j) => <span key={j}>{j > 0 && " · "}<SourceLink src={r} /></span>)}</div>
              )}
            </div>
          )}
          {t.error && <div className="meta anim">{t.error}</div>}
          {t.a === undefined && !t.error && <div className="meta live">Reading the records…</div>}
        </div>
      ))}
      <div ref={end} />
      <div className="grow" />
      <form onSubmit={(e) => { e.preventDefault(); ask(q); }} className="ask-form">
        <label htmlFor="ask" className="sr">Ask about Sam&apos;s records</label>
        <input id="ask" value={q} onChange={(e) => setQ(e.target.value)} disabled={off || busy} autoComplete="off"
          placeholder={off ? "" : "e.g. What did Sam say about the CIS rate?"} />
        <button className="btn btn-primary" disabled={off || busy || !q.trim()}>Ask</button>
      </form>
    </div>
  );
}
