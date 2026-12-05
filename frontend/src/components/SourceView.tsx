"use client";
// Opens a source file with the cited row/message highlighted, so a figure can be checked in one click.
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { TopBar } from "./ui";

type Loaded =
  | { kind: "csv"; rows: string[][] }
  | { kind: "bankjson"; rows: string[][] }
  | { kind: "text"; lines: string[] }
  | { kind: "pdf" | "image" | "audio" }
  | { kind: "missing" };

function parseCsv(text: string): string[][] {
  return text.trim().split(/\r?\n/).map((line) => {
    const out: string[] = [];
    let cur = "";
    let q = false;
    for (const ch of line) {
      if (ch === '"') q = !q;
      else if (ch === "," && !q) { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  });
}

/** Full-page view (cmd-click / shared link). In the app, sources open in the drawer instead. */
export function SourceView() {
  const params = useSearchParams();
  const router = useRouter();
  const file = params.get("file") ?? "";
  const locator = params.get("locator") ?? "";
  // Opened from inside the app: go back. Opened in a fresh tab there is no history, so go to Chase.
  const back = () => (window.history.length > 1 ? router.back() : router.push("/"));
  return (
    <div className="app">
      <TopBar active="chase" decisions={0} who="TM" />
      <div className="srcwrap">
        <div>
          <button className="linkbtn" style={{ fontSize: 13 }} onClick={back}>← Back</button>
          <Link href="/" style={{ fontSize: 13, marginLeft: 16, color: "var(--text3)" }}>Chase</Link>
          <div className="crumb" style={{ marginTop: 12 }}>Source</div>
          <h1 style={{ fontSize: 18 }} className="num">{file}</h1>
          <div className="subhead num">{locator}{" · "}<a href={`/api/source?file=${encodeURIComponent(file)}`} target="_blank">Open raw file</a></div>
        </div>
        <SourceBody key={file} file={file} locator={locator} />
      </div>
    </div>
  );
}

/** The file itself, with the cited row or message highlighted and scrolled into view. */
export function SourceBody({ file, locator, compact }: { file: string; locator: string; compact?: boolean }) {
  const url = `/api/source?file=${encodeURIComponent(file)}`;
  const ext = file.split(".").pop()?.toLowerCase();
  const mediaKind = ext === "pdf" ? "pdf" : ext === "jpg" || ext === "jpeg" || ext === "png" ? "image"
    : ext === "ogg" || ext === "opus" || ext === "mp3" ? "audio" : null;
  const [fetched, setData] = useState<Loaded | null>(null);
  const data: Loaded | null = mediaKind ? { kind: mediaKind } : fetched;
  const hlRef = useRef<HTMLElement | null>(null);

  const row = Number(locator.match(/^row (\d+)$/)?.[1] ?? NaN);
  const msg = locator.match(/^message (\d{2}\/\d{2}\/\d{4}) (\d{2}:\d{2}:\d{2})$/);

  useEffect(() => {
    if (mediaKind) return;
    fetch(url).then(async (r) => {
      if (!r.ok) return setData({ kind: "missing" });
      const text = await r.text();
      if (ext === "csv") return setData({ kind: "csv", rows: parseCsv(text) });
      if (ext === "json") {
        try {
          const tx = JSON.parse(text)?.Data?.Transaction as Record<string, unknown>[] | undefined;
          if (tx) {
            return setData({
              kind: "bankjson",
              rows: tx.map((t) => [
                String(t.BookingDateTime ?? "").slice(0, 10),
                String(t.TransactionInformation ?? ""),
                (t.CreditDebitIndicator === "Debit" ? "−" : "") + String((t.Amount as { Amount?: string })?.Amount ?? ""),
                String(t.TransactionId ?? ""),
              ]),
            });
          }
        } catch { /* fall through to text */ }
      }
      setData({ kind: "text", lines: text.split(/\r?\n/) });
    });
  }, [url, ext, mediaKind]);

  useEffect(() => {
    hlRef.current?.scrollIntoView({ block: "center" });
  }, [fetched]);

  const msgNeedle = msg ? `[${msg[1]}, ${msg[2]}]` : null;

  return (
    <>
        {!data && <div className="meta">Loading…</div>}
        {data?.kind === "missing" && <div className="meta">File not found.</div>}
        {data?.kind === "pdf" && <iframe src={url} title={file} style={{ width: "100%", height: compact ? "calc(100vh - 140px)" : "80vh", border: "1px solid var(--line)" }} />}
        {data?.kind === "audio" && <audio controls src={url} style={{ width: "100%" }} />}
        {data?.kind === "image" && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={file} style={{ maxWidth: "100%", border: "1px solid var(--line)" }} />
        )}
        {(data?.kind === "csv" || data?.kind === "bankjson") && (
          <table className="raw num">
            <tbody>
              {data.kind === "bankjson" && <tr><th>row</th><th>date</th><th>description</th><th>amount</th><th>id</th></tr>}
              {data.rows.map((r, i) => {
                const n = i + 1; // CSV: row 1 is the header; bank JSON: rows are 1-based transactions
                const hl = n === row;
                const Cell = data.kind === "csv" && i === 0 ? "th" : "td";
                return (
                  <tr key={i} className={hl ? "hl" : ""} ref={hl ? (el) => { hlRef.current = el; } : undefined}>
                    <td className="muted">{n}</td>
                    {r.map((c, j) => <Cell key={j}>{c}</Cell>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {data?.kind === "text" && (
          <div className="textfile num">
            {data.lines.map((l, i) => {
              const hl = msgNeedle ? l.includes(msgNeedle) : i + 1 === row;
              return <span key={i} className={hl ? "hlt" : ""} ref={hl ? (el) => { hlRef.current = el; } : undefined}>{l || " "}{"\n"}</span>;
            })}
          </div>
        )}
    </>
  );
}
