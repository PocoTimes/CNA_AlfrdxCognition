#!/usr/bin/env node
// Start n8n locally with the chase workflow imported and active.
//
//   node n8n/start.mjs            (from the repo root; needs Node 24, see README)
//
// Settings come from the repo's single .env (or the real environment, which wins). The Gemini and ElevenLabs keys
// are handed to n8n through CREDENTIALS_OVERWRITE_DATA, n8n's built-in way to fill credentials from the environment:
// they are never written to the workflow, the credential file or n8n's database.
// n8n itself: N8N_BIN if set, else `npx n8n@2` (first run downloads n8n, which takes a few minutes).
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

// Load <repo>/.env without overriding variables already set in the shell.
try {
  for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env: use the real environment */
}

const { GEMINI_API_KEY, ELEVENLABS_API_KEY } = process.env;
if (!GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY is not set. Put it in .env (template: .env.example).");
  process.exit(1);
}
if (!ELEVENLABS_API_KEY) console.warn("ELEVENLABS_API_KEY is not set: Sam will reply in text only (no voice notes).");

const overwrite = { googlePalmApi: { apiKey: GEMINI_API_KEY } };
if (ELEVENLABS_API_KEY) overwrite.httpHeaderAuth = { name: "xi-api-key", value: ELEVENLABS_API_KEY };

const env = {
  ...process.env,
  CREDENTIALS_OVERWRITE_DATA: JSON.stringify(overwrite),
  N8N_USER_FOLDER: process.env.N8N_USER_FOLDER || path.join(HERE, ".data"), // git-ignored, separate from any other n8n
  N8N_PORT: process.env.N8N_PORT || "5678",
  // lets the workflow read ELEVENLABS_VOICE_ID / ELEVENLABS_TTS_MODEL / CHASE_APP_URL (it has defaults for each)
  N8N_BLOCK_ENV_ACCESS_IN_NODE: "false",
  N8N_DIAGNOSTICS_ENABLED: "false",
  N8N_PERSONALIZATION_ENABLED: "false",
};
const [bin, ...pre] = process.env.N8N_BIN ? [process.env.N8N_BIN] : ["npx", "--yes", "n8n@2"];
const n8n = (args) => spawnSync(bin, [...pre, ...args], { env, stdio: "inherit", shell: process.platform === "win32" });

for (const args of [
  ["import:credentials", `--input=${path.join(HERE, "credentials.json")}`],
  ["import:workflow", `--input=${path.join(HERE, "chase_workflow.json")}`],
  ["publish:workflow", "--id=kkChaseLoop00001"],
]) {
  const r = n8n(args);
  if (r.status !== 0) {
    console.error(`n8n ${args[0]} failed (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
}

console.log(`\nn8n starting on http://localhost:${env.N8N_PORT}`);
console.log(`The app's N8N_WEBHOOK_URL should be http://localhost:${env.N8N_PORT}/webhook/chase\n`);
spawn(bin, [...pre, "start"], { env, stdio: "inherit", shell: process.platform === "win32" }).on("exit", (c) => process.exit(c ?? 0));
