// Loads backend/.env into process.env (Node's built-in loader, Node 21.7+).
// Variables already set in the shell win over the file. A missing .env is fine (the app falls back to the mock provider).
import fs from "node:fs";
import path from "node:path";

const file = path.join(process.cwd(), ".env");
if (fs.existsSync(file)) {
  const before = new Set(Object.keys(process.env));
  const saved = Object.fromEntries([...before].map((k) => [k, process.env[k]]));
  process.loadEnvFile(file);
  for (const k of before) process.env[k] = saved[k]; // keep shell values
}
