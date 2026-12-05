# Chase: design handoff

Frontend for the Alfrd hackathon, Agents in the Middle track, Chase route, client Hughes Build & Renovate (Sam Hughes).

The files in `screens/` are design mockups, not production code. Use them as the visual and structural reference and rebuild in React + TypeScript. They use a mockup format (`<x-dc>`, `<helmet>`, `{{ }}` holes, `sc-for`, `sc-if`): ignore that wrapper and read the markup and inline styles.

**All data in the mockups is invented** (amounts, invoice numbers, file paths, the voice note). Replace it with real records from the Keane & Keith pack via the backend. Never hardcode a figure from the mockups.

## Screens and flow

| File | Screen | Purpose |
| --- | --- | --- |
| `AgentPanel.html` | Main working screen | Left 2/3: item queue + item detail. Right 1/3: agent panel with tabs Activity / Draft / Ask and a pinned approval card. **Build this one first.** |
| `Main.html` | Queue without agent panel | Same queue + detail, with the draft as a third column. Fallback layout if the agent panel slips. |
| `AfterReply.html` | After ingesting a reply | Transcript line by line, each line tagged with the item it changed; statuses updated; follow-up draft with only open items. |
| `FionaHandoff.html` | Fiona's decision queue | Two readings of a disputed figure side by side, what would settle it, three decision buttons, history. |
| `Overview.html` | Practice overview (Level 3, stretch) | Client table with counts. Build only if everything else works. |

Demo path: AgentPanel (queue, trace, approve send) → ingest reply → AfterReply → FionaHandoff.

## Design tokens

Black and white only. No accent colour, no shadows, no gradients.

```ts
export const theme = {
  ink: "#0A0A0A",
  text2: "#525252",      // secondary text
  text3: "#737373",      // labels, meta, source refs
  textOff: "#A3A3A3",    // zero counts only
  line: "#E5E5E5",       // panel dividers
  lineSoft: "#F0F0F0",   // row dividers
  rowSelected: "#F7F7F7",
  agentBg: "#FCFCFC",    // agent panel ground
  white: "#FFFFFF",
  radius: 4,             // buttons and inputs only; panels have no radius
  font: "Geist, system-ui, sans-serif",
};
```

- Font: Geist 400/500/600 from Google Fonts. No monospace anywhere.
- Every number (amounts, counts, times, row numbers) gets `font-variant-numeric: tabular-nums` so columns align.
- Base size 14px; meta 12px; item refs 11px; h1 22px/600, letter-spacing -0.02em.
- Layout is one flat app frame: panels separated by 1px `line` borders. No cards, no nesting boxes more than two deep.
- Selected row: background `rowSelected` plus `box-shadow: inset 2px 0 0 #0A0A0A`.
- Buttons: one pair only. Primary = black fill, white text. Secondary = white, 1px `#D4D4D4` border. Tertiary = plain grey text. Min height 40px.
- Tabs: text only, active tab has a 1.5px black underline.

## Status markers (no colour, shape carries meaning)

| Status | Marker |
| --- | --- |
| Not asked | 8×1.5px grey dash |
| Asked | 8px hollow circle, 1.5px black border |
| Partial | 8px circle, left half filled black |
| Needs Fiona | 8px filled black square |
| Cleared | ✓, row text grey with line-through |

Always pair the marker with a text label somewhere in the row (screen readers and the video).

## Components

- `StatusMarker({ status })`
- `ItemRow({ item, selected, onSelect })`: marker, title, amount right-aligned, ref line `001 · bank.csv r33 · INV-HB-112`.
- `ReconTable({ lines, total, bankRef })`: rows with label, source ref, amount; total row above a 1px black rule; ✓ or ✕ against the bank row.
- `Transcript({ lines })`: numbered lines; lines that changed an item get a right-aligned tag `002 · to Fiona`; the line sent to Fiona is highlighted like a selected row.
- `TraceStep({ step })`: time, timeline node, verb in 500 weight, detail; computed steps show `· in code`.
- `ApprovalCard({ pendingAction })`: pinned at the bottom of the agent panel on every tab.
- `AgentTabs`: Activity / Draft / Ask; one `tab` state value.

## Data contract (agree with backend)

```ts
type Status = "not_asked" | "asked" | "partial" | "needs_fiona" | "cleared";

type SourceRef = { file: string; row?: number; page?: number; line?: number; label: string };

type Item = {
  id: string;              // "001"
  title: string;
  amount: number;          // computed by backend, never by the model
  status: Status;
  evidence: SourceRef[];   // at least one, or the item must not render
  recon?: { label: string; amount: number; source?: SourceRef }[];
  history: { at: string; text: string }[];
};

type ReplyLine = { n: number; text: string; changes?: { item: string; to: Status } };

type TraceStep = { at: string; action: string; detail: string; by: "code" | "model"; refs?: SourceRef[] };

type PendingAction = { kind: "send_message"; summary: string; draftId: string } | null;
```

The trace comes from a backend `trace.jsonl` written as the agent runs. The frontend renders it; it never invents steps.

## Rules the UI must enforce

1. Nothing sends a message or changes a record without the user clicking Approve on the `ApprovalCard`. The Ask tab can only create a `PendingAction`.
2. Every figure on screen links to its source reference.
3. Importing the same file twice must not duplicate items: show `Re-run on same file: 0 new items, 0 duplicates`.
4. Anything mocked gets a visible "Sample data" or "Mocked" label.

## Motion

Only on the agent panel: trace steps fade up 4px over 0.3s as they arrive, and the current step's node blinks while the agent runs. Disable both under `prefers-reduced-motion`. No other animation.

## Build order

1. `ItemRow` + `StatusMarker` rendering real items from backend JSON.
2. Detail pane with `ReconTable` and source links.
3. Agent panel: Activity tab from `trace.jsonl`, `ApprovalCard`.
4. Ingest reply → `Transcript` + status changes.
5. Fiona screen.
6. Draft and Ask tabs, then Overview if time allows.
