import path from "node:path";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// One env file for the whole repo: <repo>/.env (git-ignored; template in .env.example) holds the Gemini, ElevenLabs
// and n8n settings. A frontend/.env.local, if present, still loads too.
loadEnvConfig(path.join(process.cwd(), ".."));

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
};

export default nextConfig;
