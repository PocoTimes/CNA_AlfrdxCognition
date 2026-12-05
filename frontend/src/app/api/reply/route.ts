// Client replies coming back from n8n (Sam, played by an AI Agent on Gemini).
// POST {client, from?, text, attachments?: ["bank_statement"], staged?, via?}
// Only saves the reply into the live inbox. Fiona sees it in the UI and runs the agent on it with
// "Read Sam's reply" (chase/run.py reply); nothing is decided or sent from here.
import { saveClientReply } from "@/lib/agent";

export async function POST(request: Request) {
  try {
    const saved = await saveClientReply(await request.json());
    return Response.json({ ok: true, ...saved });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}
