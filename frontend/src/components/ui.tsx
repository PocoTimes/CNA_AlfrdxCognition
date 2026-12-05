"use client";
import Link from "next/link";
import type { SourceRef, Status } from "@/lib/types";
import { useSourceDrawer } from "./SourceDrawer";

export const STATUS_LABEL: Record<Status, string> = {
  not_asked: "Not asked",
  asked: "Asked",
  partial: "Partial",
  needs_fiona: "Needs Fiona",
  cleared: "Cleared",
};

export function StatusMarker({ status }: { status: Status }) {
  if (status === "cleared")
    return <span className="mk mk-cleared" role="img" aria-label={STATUS_LABEL[status]}>✓</span>;
  return <span className={`mk mk-${status}`} role="img" aria-label={STATUS_LABEL[status]} />;
}

const gbp = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const money = (n: number) => gbp.format(n).replace("-", "−");

export function sourceHref(ref: SourceRef) {
  return `/source?file=${encodeURIComponent(ref.file)}&locator=${encodeURIComponent(ref.locator)}`;
}

export const basename = (f: string) => f.split("/").pop() ?? f;

/** Short "file locator" reference, e.g. "transactions-2026-10.json r34". */
export function shortRef(ref: SourceRef) {
  const loc = ref.locator
    .replace(/^row (\d+)$/, "r$1")
    .replace(/^page (\d+)$/, "p$1")
    .replace(/^image \(OCR\)$/, "OCR")
    .replace(/^voice note transcript$/, "transcript")
    .replace(/^file$/, "");
  let name = basename(ref.file);
  const photo = name.match(/^\d+-PHOTO-(\d{4})-(\d{2})-(\d{2})/);
  if (photo) name = `WhatsApp photo ${photo[3]}/${photo[2]}`;
  if (name === "_chat.txt") {
    const m = ref.locator.match(/^message (\d{2})\/(\d{2})\/\d{4} (\d{2}:\d{2})/);
    return m ? `WhatsApp ${m[1]}/${m[2]} ${m[3]}` : "WhatsApp chat";
  }
  if (/-AUDIO-/.test(name)) name = "voice note";
  return `${name}${loc ? ` ${loc}` : ""}`;
}

export function SourceLink({ src: r, children, className }: { src: SourceRef; children?: React.ReactNode; className?: string }) {
  const openDrawer = useSourceDrawer();
  return (
    <Link
      href={sourceHref(r)}
      className={`num ${className ?? ""}`}
      title={`${r.file} · ${r.locator}`}
      onClick={(e) => {
        // Plain click: open in the drawer and stay put. Modified click: let the browser open a tab.
        if (!openDrawer || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        openDrawer(r);
      }}
    >
      {children ?? shortRef(r)}
    </Link>
  );
}

export function Amount({ value, source }: { value: number | null; source?: SourceRef }) {
  if (value === null) return <span className="num muted">–</span>;
  const text = money(value);
  return source ? (
    <SourceLink src={source} className="amt">{text}</SourceLink>
  ) : (
    <span className="num amt">{text}</span>
  );
}

export function TopBar({ active, decisions, who, onReset }: {
  active: "chase" | "decisions"; decisions: number; who: "TM" | "FK"; onReset?: () => void;
}) {
  return (
    <header className="topbar">
      <Link href="/" className="brand">Keane &amp; Keith</Link>
      <nav className="topnav" aria-label="Main">
        <Link href="/" className={active === "chase" ? "on" : ""}>Chase</Link>
        <Link href="/decisions" className={active === "decisions" ? "on" : ""}>
          Decisions <span className="num">{decisions}</span>
        </Link>
      </nav>
      <div className="grow" />
      <span className="tag">Synthetic data · Keane &amp; Keith pack, Alfrd (CC BY 4.0)</span>
      {onReset && <button className="btn btn-tertiary" onClick={onReset}>Reset demo</button>}
      <span className="avatar" aria-label={who === "TM" ? "Signed in as Tom" : "Signed in as Fiona"}>{who}</span>
    </header>
  );
}

export function fmtTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
export function fmtDay(iso: string) {
  return new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}
