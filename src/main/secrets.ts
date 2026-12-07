// Encrypted secret store for API keys. Uses Electron safeStorage, which is backed by
// the macOS Keychain (and DPAPI on Windows, libsecret on Linux). Keys are written to
// userData/secrets.json as ciphertext and are never exposed to any renderer — the
// renderer only ever learns whether a key is present (a boolean), never its value.
import fs from "node:fs";
import path from "node:path";
import { app, safeStorage } from "electron";

type SecretStore = Record<string, string>; // name -> "v1:<base64 ciphertext>" | "pt:<base64 plaintext>"

function file(): string {
  return path.join(app.getPath("userData"), "secrets.json");
}

function read(): SecretStore {
  try {
    const raw = fs.readFileSync(file(), "utf8");
    const json: unknown = JSON.parse(raw);
    return json && typeof json === "object" ? (json as SecretStore) : {};
  } catch {
    return {};
  }
}

function write(store: SecretStore): void {
  const tmp = `${file()}.tmp`;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(store), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

/** True when OS-backed encryption is available (Keychain on macOS). */
export function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

export function setSecret(name: string, value: string): void {
  const store = read();
  if (encryptionAvailable()) {
    store[name] = `v1:${safeStorage.encryptString(value).toString("base64")}`;
  } else {
    // No OS keyring (e.g. a headless Linux box). Degrade to obfuscated-at-rest and
    // rely on the file's 0600 perms; callers can warn the user via encryptionAvailable().
    store[name] = `pt:${Buffer.from(value, "utf8").toString("base64")}`;
  }
  write(store);
}

export function getSecret(name: string): string | null {
  const v = read()[name];
  if (!v) return null;
  try {
    if (v.startsWith("v1:")) return safeStorage.decryptString(Buffer.from(v.slice(3), "base64"));
    if (v.startsWith("pt:")) return Buffer.from(v.slice(3), "base64").toString("utf8");
  } catch {
    return null;
  }
  return null;
}

/** Presence check that doesn't attempt decryption. */
export function hasSecret(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(read(), name);
}

export function deleteSecret(name: string): void {
  const store = read();
  if (name in store) {
    delete store[name];
    write(store);
  }
}
