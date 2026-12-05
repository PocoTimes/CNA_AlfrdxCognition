"use client";
// Sources open in a drawer over the current screen, so checking a figure never loses your place.
// Cmd/Ctrl/middle-click still opens the full /source page in a new tab.
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { SourceRef } from "@/lib/types";
import { SourceBody } from "./SourceView";

type Open = (ref: SourceRef) => void;
const Ctx = createContext<Open | null>(null);
export const useSourceDrawer = () => useContext(Ctx);

export function SourceDrawerProvider({ children }: { children: React.ReactNode }) {
  const [ref, setRef] = useState<SourceRef | null>(null);
  const open = useCallback<Open>((r) => setRef(r), []);
  const close = useCallback(() => setRef(null), []);

  useEffect(() => {
    if (!ref) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ref, close]);

  return (
    <Ctx.Provider value={open}>
      {children}
      {ref && (
        <div className="drawer-wrap">
          <div className="drawer-backdrop" onClick={close} aria-hidden />
          <aside className="drawer" role="dialog" aria-modal="true" aria-label={`Source: ${ref.file}`}>
            <div className="drawer-head">
              <div style={{ minWidth: 0 }}>
                <div className="crumb">Source · {ref.locator}</div>
                <div className="num drawer-title" title={ref.file}>{ref.file}</div>
                {ref.note && <div className="meta" style={{ marginTop: 2 }}>{ref.note}</div>}
              </div>
              <div className="grow" />
              <a className="btn btn-tertiary" href={`/source?file=${encodeURIComponent(ref.file)}&locator=${encodeURIComponent(ref.locator)}`} target="_blank">Open in new tab</a>
              <button className="btn btn-secondary" onClick={close} autoFocus aria-label="Close source">Close <span className="kbd">esc</span></button>
            </div>
            <div className="drawer-body">
              <SourceBody key={`${ref.file}|${ref.locator}`} file={ref.file} locator={ref.locator} compact />
            </div>
          </aside>
        </div>
      )}
    </Ctx.Provider>
  );
}
