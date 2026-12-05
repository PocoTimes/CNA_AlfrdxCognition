"use client";
// The email fraud check (`run.py phish`) as its own view: what was scanned, which checks ran and what each
// caught, and every held email with the agent's reasons. Holds are released only in Decisions, by Fiona.
import Link from "next/link";
import type { AppState, Hold } from "@/lib/types";
import { SourceLink } from "./ui";

// The checks phish.py runs, matched against the reasons it writes for each hold.
const CHECKS = [
  { name: "Look-alike sender", what: "Domain a dash or letter away from a sender we already know", re: /look-alike/i, gate: "sender" },
  { name: "Fake official sender", what: "Says HMRC or gov but isn't sent from gov.uk", re: /official body/i, gate: "sender" },
  { name: "Asks for a money action", what: "Change bank details, send card details, claim a refund", re: /money action/i, gate: "money" },
  { name: "Bank details don't match", what: "New account differs from the one on the genuine invoice", re: /doesn't match the one on/i },
  { name: "Link to another domain", what: "Link points somewhere other than the real sender", re: /^Link goes to/i },
  { name: "Pressure wording", what: "Urgent, within 48 hours, avoid cancellation", re: /urgency/i },
] as const;

const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1).replace(/-/g, " ");
export const holdClient = (h: Hold) => {
  const f = h.evidence[0]?.file ?? "";
  const m = f.match(/^(?:clients|this-week)\/([^/]+)\//);
  return m ? cap(m[1]) : f.startsWith("firm/") ? "Firm inbox" : "Email";
};
const subject = (h: Hold) => h.title.replace(/^On hold: /, "").replace(/^"|"$/g, "");

export function FraudRow({ state, selected, onSelect }: { state: AppState; selected: boolean; onSelect: () => void }) {
  const held = state.holds.filter((h) => h.status === "on_hold").length;
  const scan = state.fraudScan;
  return (
    <button className={`row enter ${selected ? "sel" : ""}`} onClick={onSelect}>
      <span className={`mk ${held ? "mk-needs_fiona" : "mk-asked"}`} aria-hidden />
      <span className="t">Email fraud check</span>
      <span className="num ref">{state.phishError ? "skipped" : `${state.holds.length} held`}</span>
      <span className="num ref r">
        {state.phishError ? "couldn't run" : `${scan?.scanned ?? "all"} emails · ${held ? `${held} waiting for Fiona` : "all checked"}`}
      </span>
    </button>
  );
}

export function FraudView({ state }: { state: AppState }) {
  const scan = state.fraudScan;
  const holds = state.holds;
  if (state.phishError) {
    return (
      <div>
        <div className="kicker">EMAIL FRAUD CHECK</div>
        <h2>The scan couldn&apos;t run</h2>
        <p className="prose muted" style={{ marginTop: 8 }}>{state.phishError}. Detection still finished; no email was checked this run.</p>
      </div>
    );
  }
  const passed = scan ? scan.scanned - holds.length : null;
  return (
    <>
      <div>
        <div className="kicker">EMAIL FRAUD CHECK · ALL CLIENTS</div>
        <h2>{holds.length ? `${holds.length} payment request${holds.length === 1 ? "" : "s"} held` : "No suspicious payment requests"}{scan ? ` out of ${scan.scanned} emails` : ""}</h2>
        {scan && (
          <div className="subhead num">
            {scan.sources.filter((x) => x.n).map((x) => `${x.label} ${x.n}`).join(" · ")} · {scan.ms} ms · rules in code, no model
          </div>
        )}
      </div>

      <section>
        <div className="section-label">Checks on every email</div>
        <table className="ev checks">
          <tbody>
            {CHECKS.map((c, i) => {
              const hit = holds.filter((h) => h.reasons.some((r) => c.re.test(r))).length;
              return (
                <tr key={c.name} className="enter" style={{ animationDelay: `${i * 0.05}s` }}>
                  <td><span className={`ck ${hit ? "hit" : ""}`} aria-hidden />{c.name}</td>
                  <td className="ex">{c.what}</td>
                  <td className="src num">{hit ? `${hit} caught` : "none"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="meta" style={{ marginTop: 8, maxWidth: 600 }}>
          An email is held only when a suspicious sender (look-alike or fake official) asks for a money action. The other checks add reasons; on their own they hold nothing. Normal senders are learned from the pack: a domain seen in two or more emails.
        </p>
      </section>

      <section>
        <div className="section-label">Held{passed !== null ? ` · ${passed} passed every check` : ""}</div>
        <div className="holds">
          {holds.map((h, i) => {
            const [email, ...onFile] = h.evidence;
            const done = h.status === "verified";
            return (
              <article key={h.id} className="hold enter" style={{ animationDelay: `${0.3 + i * 0.08}s` }}>
                <div className="kicker num">{holdClient(h)} · {h.date.replace(/ \+0000$/, "").replace(/:00$/, "")}{h.forwarded_by ? ` · forwarded by ${h.forwarded_by.replace(/ <.*>$/, "")}` : ""}</div>
                <div className="hold-t">{subject(h)}</div>
                {email?.excerpt && <div className="meta num">{email.excerpt.split(" | ")[0]}</div>}
                <ul className="reasons">
                  {h.reasons.map((r, j) => <li key={j}>{r}</li>)}
                </ul>
                <div className="hold-foot">
                  {email && <SourceLink src={email}>The email</SourceLink>}
                  {onFile[0] && <SourceLink src={onFile[0]}>Genuine invoice on file</SourceLink>}
                  <span className="grow" />
                  {done
                    ? <span className="meta">Checked: {h.resolution}</span>
                    : <Link className="btn btn-secondary" href={`/decisions?item=${encodeURIComponent(h.id)}`}>Check in Decisions</Link>}
                </div>
              </article>
            );
          })}
          {holds.length === 0 && <p className="prose muted">Every email passed.</p>}
        </div>
      </section>
    </>
  );
}
