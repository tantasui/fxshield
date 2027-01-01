// Creates the throwaway owner passkey and writes it to .env. Never prints it, never replaces one.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { newPasskeyPrivateKey } from "./lib/passkey.ts";

const NAME = "OWNER_PASSKEY_PRIVATE_KEY";
if (!existsSync(".env")) {
  console.error("No .env yet. Run: cp .env.example .env");
  process.exit(1);
}
const text = readFileSync(".env", "utf8");
const line = new RegExp(`^${NAME}=(.*)$`, "m");
if (line.exec(text)?.[1]?.trim()) {
  console.error(`${NAME} is already set. A different key is a different owner, so it was left alone.`);
  process.exit(1);
}
const entry = `${NAME}=${newPasskeyPrivateKey()}`;
writeFileSync(".env", line.test(text) ? text.replace(line, entry) : `${text.replace(/\n*$/, "\n")}${entry}\n`);
chmodSync(".env", 0o600);
console.log(`${NAME} written to .env. Keep a copy: it is the only key that can change or freeze this agent.`);
