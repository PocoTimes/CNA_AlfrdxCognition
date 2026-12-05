import { connection } from "next/server";
import { getState } from "@/lib/agent";

export async function GET() {
  await connection();
  return Response.json(await getState());
}
