// Integration seam for the Ask tab. The answering backend lives outside this app (chase/ask_server.py
// today; Cognition can take the same slot): set ASK_AGENT_URL and this route forwards
// { question, client, items, holds } and expects { answer: string, refs?: SourceRef[] } back.
// It can only answer; it never sends or changes a record (anything it proposes goes through approval).
import { askContext } from "@/lib/agent";

export async function POST(request: Request) {
  const url = process.env.ASK_AGENT_URL;
  if (!url) return Response.json({ error: "Ask isn't connected (set ASK_AGENT_URL)." }, { status: 501 });
  const { question } = (await request.json()) as { question: string };
  const ctx = await askContext();
  if (!ctx) return Response.json({ error: "Run the agent first: there are no records to answer from yet." }, { status: 409 });
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, ...ctx }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!r.ok) return Response.json({ error: `The Ask backend returned ${r.status}.` }, { status: 502 });
    const data = (await r.json()) as { answer?: string; refs?: unknown[] };
    return Response.json({ answer: String(data.answer ?? ""), refs: Array.isArray(data.refs) ? data.refs : [] });
  } catch (e) {
    const why = e instanceof Error && e.name === "TimeoutError" ? "took too long to answer" : "isn't running";
    return Response.json({ error: `The Ask backend ${why} (${url}).` }, { status: 502 });
  }
}
