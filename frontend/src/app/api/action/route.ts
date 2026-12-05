import { approve, decide, detect, editDraft, getState, ingestReply, reject, reset, verifyHold } from "@/lib/agent";

type Body =
  | { type: "detect" }
  | { type: "approve"; draftId: string; text?: string }
  | { type: "edit_draft"; draftId: string; text: string }
  | { type: "reject"; draftId: string }
  | { type: "ingest_reply" }
  | { type: "decide"; itemId: string; option: string; note?: string }
  | { type: "verify_hold"; id: string; outcome: string; note?: string }
  | { type: "reset" };

export async function POST(request: Request) {
  const body = (await request.json()) as Body;
  try {
    switch (body.type) {
      case "detect": await detect(); break;
      case "approve": await approve(body.draftId, body.text); break;
      case "edit_draft": await editDraft(body.draftId, body.text); break;
      case "reject": await reject(body.draftId); break;
      case "ingest_reply": await ingestReply(); break;
      case "decide": await decide(body.itemId, body.option, body.note ?? ""); break;
      case "verify_hold": await verifyHold(body.id, body.outcome, body.note ?? ""); break;
      case "reset": await reset(); break;
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
    return Response.json(await getState());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 409 });
  }
}
