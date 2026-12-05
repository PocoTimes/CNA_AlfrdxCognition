"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { AppState } from "@/lib/types";
import { fmtTime } from "./ui";

// ---------------------------------------------------------------- toast
export type Toast = { text: string; action?: { label: string; href?: string; onClick?: () => void } };

export function useToast() {
  const [toast, setToast] = useState<(Toast & { id: number }) | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5200);
    return () => clearTimeout(t);
  }, [toast]);
  return { toast, show: (t: Toast) => setToast({ ...t, id: Date.now() }), hide: () => setToast(null) };
}

export function ToastView({ toast, hide }: { toast: (Toast & { id: number }) | null; hide: () => void }) {
  return (
    <div aria-live="polite" role="status">
      {toast && (
        <div className="toast" key={toast.id}>
          <span>{toast.text}</span>
          {toast.action && (toast.action.href
            ? <Link href={toast.action.href}>{toast.action.label}</Link>
            : <button onClick={() => { toast.action!.onClick?.(); hide(); }}>{toast.action.label}</button>)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- journey
type StepState = "done" | "current" | "todo";

export function journeySteps(s: AppState): { label: string; sub: string; state: StepState }[] {
  const fiona = s.items.filter((i) => i.status === "needs_fiona").length;
  const decided = s.items.filter((i) => i.decision).length;
  const forSam = s.items.filter((i) => i.ask === "client").length;
  const firstSend = s.sent[0];
  const followUp = s.stage === "after_reply" && s.pending;

  const find: StepState = s.stage === "empty" ? "current" : "done";
  const ask: StepState = s.stage === "empty" ? "todo" : s.stage === "chase" ? "current" : "done";
  const read: StepState = s.stage === "sent" ? "current" : s.stage === "after_reply" ? (followUp ? "current" : "done") : "todo";
  const decide: StepState = s.stage !== "after_reply" ? "todo" : followUp ? "todo" : fiona > 0 ? "current" : "done";

  return [
    { label: "Find gaps", state: find, sub: s.stage === "empty" ? "Agent reads Sam's records" : `${s.items.length} items · ${forSam} for Sam` },
    { label: "Ask Sam", state: ask, sub: firstSend ? `Sent ${fmtTime(firstSend.at).slice(0, 5)}` : s.pending ? "Draft waiting for you" : s.stage === "chase" ? "Draft rejected" : "" },
    { label: "Read reply", state: read, sub: s.reply ? (followUp ? "Follow-up waiting for you" : `${s.reply.counts.cleared} cleared · ${s.reply.counts.waiting} waiting`) : s.stage === "sent" ? "Sam replied" : "" },
    { label: "Fiona decides", state: decide, sub: s.stage === "after_reply" || decided ? (fiona ? `${fiona} waiting${decided ? ` · ${decided} decided` : ""}` : decided ? `${decided} decided` : "Nothing for Fiona") : "" },
  ];
}

export function Journey({ state }: { state: AppState }) {
  const steps = journeySteps(state);
  return (
    <ol className="journey" aria-label="Progress">
      {steps.map((st, i) => (
        <li key={st.label} className={`jstep ${st.state}`} aria-current={st.state === "current" ? "step" : undefined}>
          <span className="bar" aria-hidden />
          <span className="jn num">{st.state === "done" ? "✓" : i + 1}</span>
          <span className="jl">{st.label}</span>
          <span className="js num">{st.sub}</span>
        </li>
      ))}
    </ol>
  );
}
