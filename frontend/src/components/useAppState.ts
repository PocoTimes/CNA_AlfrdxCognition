"use client";
import { useCallback, useEffect, useState } from "react";
import type { AppState } from "@/lib/types";

type Action =
  | { type: "detect" }
  | { type: "approve"; draftId: string; text?: string }
  | { type: "edit_draft"; draftId: string; text: string }
  | { type: "reject"; draftId: string }
  | { type: "ingest_reply" }
  | { type: "decide"; itemId: string; option: string; note?: string }
  | { type: "verify_hold"; id: string; outcome: string; note?: string }
  | { type: "reset" };

export function useAppState() {
  const [state, setState] = useState<AppState | null>(null);
  const [busy, setBusy] = useState<Action["type"] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/state", { cache: "no-store" })
      .then((r) => r.json())
      .then((s) => live && setState(s))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, []);

  const act = useCallback(async (a: Action): Promise<AppState | null> => {
    setBusy(a.type);
    setError(null);
    try {
      const r = await fetch("/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(a),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
      setState(data);
      return data as AppState;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(null);
    }
  }, []);

  return { state, busy, error, act };
}
