// Serves a raw file from the data pack, so every figure on screen can link to its source.
// Only paths inside clients/, this-week/, firm/ (emails the fraud scan cites) and integration/inbox/
// (live or simulated replies saved by the integration layer) are served.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { PACK } from "@/lib/agent";

const TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".csv": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".eml": "text/plain; charset=utf-8",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".mp3": "audio/mpeg",
};

export async function GET(request: NextRequest) {
  const rel = request.nextUrl.searchParams.get("file") ?? "";
  const abs = path.resolve(PACK, rel);
  const allowed = ["clients", "this-week", "firm", path.join("integration", "inbox")]
    .some((d) => abs.startsWith(path.join(PACK, d) + path.sep));
  if (!allowed) return new Response("Not found", { status: 404 });
  try {
    const data = await fs.readFile(abs);
    const type = TYPES[path.extname(abs).toLowerCase()] ?? "application/octet-stream";
    return new Response(new Uint8Array(data), { headers: { "content-type": type } });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
