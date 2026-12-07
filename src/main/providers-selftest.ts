// `npm run selftest:providers` — verifies the encrypted key store and provider
// resolution in a real Electron process against a throwaway profile.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { app } from "electron";
import { CHAT_INPUT_MAX, CHAT_MAX_MESSAGES, CHAT_MESSAGE_MAX, historyBudget, historyCut, transcriptBlock, transcriptBlockMax } from "../shared/chatLimits.js";
import { DEFAULT_PROVIDERS } from "../shared/providers.js";
import { MainToRenderer } from "../shared/ipc.js";
import { DEFAULT_PERSISTED, DEFAULT_RUNTIME, type SharedState } from "../shared/state.js";
import { ChatController } from "./chat.js";
import { ProviderConfigError, resolveChatProvider } from "./providers/index.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";
import { deleteSecret, encryptionAvailable, getSecret, hasSecret, setSecret } from "./secrets.js";

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function textOnlyModelCheck(): Promise<void> {
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      bodies.push(body);
      if (body.includes("image_url")) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "This model does not support image input" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"choices":[{"delta":{"content":"Answer without the screen"}}]}\n\ndata: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const state = (screenUse: SharedState["screenUse"]): SharedState => ({
      ...DEFAULT_PERSISTED,
      ...DEFAULT_RUNTIME,
      screenUse,
      smartMode: false,
      providers: {
        ...DEFAULT_PROVIDERS,
        activeChat: "openai-compat",
        openaiCompat: { label: "NanoGPT", baseUrl: `http://127.0.0.1:${port}/v1`, model: "text-only", deepModel: "" },
      },
    });
    const run = async (screenUse: SharedState["screenUse"]) => {
      const events: { channel: string; payload: Record<string, unknown> }[] = [];
      const store = { get: () => state(screenUse), patch: () => state(screenUse) } as unknown as SharedStateStore;
      const wm = { get: () => undefined, broadcast: (channel: string, payload: Record<string, unknown>) => events.push({ channel, payload }) } as unknown as WindowManager;
      const fakeShot = async () => ({ dataBase64: "iVBORw0KGgo=", contentType: "image/png" as const, width: 1, height: 1 });
      await new ChatController(store, wm, fakeShot).start({ streamId: "s1", messages: [{ role: "user", content: "What's on my screen?" }] });
      return events;
    };

    bodies.length = 0;
    const withScreen = await run("required");
    const text = withScreen.filter((e) => e.channel === MainToRenderer.chatDelta).map((e) => e.payload.delta).join("");
    const metas = withScreen.filter((e) => e.channel === MainToRenderer.chatMeta).map((e) => e.payload);
    check("a text-only model that refuses the screenshot still answers", text === "Answer without the screen" && withScreen.some((e) => e.channel === MainToRenderer.chatDone), text || JSON.stringify(withScreen.map((e) => e.channel)));
    check("…after one retry without the image", bodies.length === 2 && bodies[0]!.includes("image_url") && !bodies[1]!.includes("image_url"), `${bodies.length} request(s)`);
    check("…and the message is marked 'screen not attached' with the reason", metas.at(-1)?.screenshot === "failed" && String(metas.at(-1)?.detail).includes("doesn't accept images"), JSON.stringify(metas.at(-1)));

    bodies.length = 0;
    const noScreen = await run("off");
    check("with Screen off, one request and no screenshot", bodies.length === 1 && !bodies[0]!.includes("image_url") && !noScreen.some((e) => e.channel === MainToRenderer.chatMeta));
  } finally {
    server.close();
  }
}

export async function runProvidersSelfTest(): Promise<void> {
  try {
    const SECRET = "sk-ant-secret-DO-NOT-LEAK-12345";
    const name = "provider:anthropic:key";

    check("OS encryption available (Keychain)", encryptionAvailable(), String(encryptionAvailable()));

    setSecret(name, SECRET);
    check("hasSecret true after set", hasSecret(name));
    check("getSecret round-trips the value", getSecret(name) === SECRET);

    // Security: the raw file must NOT contain the plaintext key.
    const file = path.join(app.getPath("userData"), "secrets.json");
    const raw = fs.readFileSync(file, "utf8");
    check("key is NOT stored in plaintext on disk", !raw.includes(SECRET), encryptionAvailable() ? "ciphertext" : "WARNING: no keyring, obfuscated only");

    // Resolve the Anthropic provider (constructs the client; no network call).
    const cfgA = { ...DEFAULT_PROVIDERS, activeChat: "anthropic" as const };
    let constructed = false;
    try {
      resolveChatProvider(cfgA);
      constructed = true;
    } catch {
      constructed = false;
    }
    check("resolves Claude provider when a key is set", constructed);

    deleteSecret(name);
    check("hasSecret false after delete", !hasSecret(name));

    let threwConfig = false;
    try {
      resolveChatProvider(cfgA);
    } catch (err) {
      threwConfig = err instanceof ProviderConfigError;
    }
    check("errors clearly when no Claude key is set", threwConfig);

    // OpenAI-compatible requires baseUrl + model.
    let threwNoUrl = false;
    try {
      resolveChatProvider({ ...DEFAULT_PROVIDERS, activeChat: "openai-compat", openaiCompat: { label: "x", baseUrl: "", model: "m", deepModel: "" } });
    } catch (err) {
      threwNoUrl = err instanceof ProviderConfigError;
    }
    check("errors when OpenAI-compatible base URL is missing", threwNoUrl);

    check("resolves OpenAI-compatible provider with no key (local Ollama)", (() => {
      try {
        resolveChatProvider({ ...DEFAULT_PROVIDERS, activeChat: "openai-compat" });
        return true;
      } catch {
        return false;
      }
    })());

    // Chat turn limits: whatever the chat window builds has to fit what main accepts.
    const compat = historyBudget("openai-compat");
    const turn = (i: number, size: number) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: "x".repeat(size) });
    const chars = (list: { content: string }[]) => list.reduce((n, m) => n + m.content.length, 0);

    const short = Array.from({ length: 9 }, (_, i) => turn(i, 1_000));
    check("a conversation within budget is sent whole", historyCut(short, 0, compat) === 0);

    const long = Array.from({ length: 301 }, (_, i) => turn(i, 1_000)); // 301,000 characters
    const cut = historyCut(long, 0, compat);
    const kept = long.slice(cut);
    check("an over-budget conversation is cut, leaving headroom", cut > 0 && chars(kept) < compat.maxChars, `${kept.length} messages, ${chars(kept)} chars`);
    check("the cut starts on a user turn and keeps the newest", kept[0]?.role === "user" && kept.at(-1) === long.at(-1));
    check("the cut holds for the turns that follow", historyCut([...long, turn(301, 1_000), turn(302, 1_000)], cut, compat) === cut);

    const many = Array.from({ length: 401 }, (_, i) => turn(i, 10));
    const keptMany = many.length - historyCut(many, 0, compat);
    check("a long run of short turns stays under main's message cap", keptMany <= CHAT_MAX_MESSAGES, `${keptMany} messages`);
    check("one oversized message is still sent, alone", historyCut([turn(0, 10), turn(1, 10), turn(2, 90_000)], 0, compat) === 2);

    const spoken = Array.from({ length: 5_000 }, (_, i) => ({ role: "them" as const, text: `line ${i} ${"word ".repeat(12)}` }));
    for (const budget of [compat, historyBudget("anthropic")]) {
      const block = transcriptBlock(spoken, transcriptBlockMax(budget));
      check(
        `a long transcript keeps its newest lines and fits (${budget.maxChars.toLocaleString()} budget)`,
        block.includes("line 4999 ") && !block.includes("line 0 ") && block.includes("left out to fit") &&
          block.length + CHAT_INPUT_MAX <= CHAT_MESSAGE_MAX,
        `${block.length} chars`,
      );
    }
    check(
      "a short transcript is sent in full",
      transcriptBlock([{ role: "them", text: "Hi" }, { role: "me", text: "Hello" }], 1_000) ===
        "[Meeting transcript — new since my last message]\nThem: Hi\nMe: Hello\n[End transcript]\n\n",
    );

    // A text-only model on an OpenAI-compatible endpoint (a small hosted model, say) that
    // refuses a screenshot: the turn is answered without it, and the message says so.
    await textOnlyModelCheck();
  } catch (err) {
    check("providers self-test crashed", false, err instanceof Error ? err.stack : String(err));
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  const fallback = setTimeout(() => app.exit(1), 5_000);
  app.once("will-quit", (e) => {
    e.preventDefault();
    clearTimeout(fallback);
    app.exit(failed ? 1 : 0);
  });
  app.quit();
}
