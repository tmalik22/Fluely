// Common shape every chat provider implements, so the rest of the app doesn't care
// whether answers come from Anthropic, NanoGPT, or a local model.
export type ChatRole = "user" | "assistant";
export type ImageAttachment = { mediaType: "image/png" | "image/jpeg"; dataBase64: string };
export type ChatMessage = {
  role: ChatRole;
  content: string;
  /** Images to show the model alongside this message (the chat attaches a screenshot). */
  images?: ImageAttachment[];
};

/** How hard the model should think. Providers without an effort control ignore it. */
export type Effort = "low" | "medium" | "high";

export type StreamChatArgs = {
  system?: string;
  messages: ChatMessage[];
  signal: AbortSignal;
  effort?: Effort;
  onText: (delta: string) => void;
};

export interface ChatProvider {
  readonly label: string;
  streamChat(args: StreamChatArgs): Promise<void>;
}

/** Normalize a base URL and append a path without doubling slashes. */
export function joinUrl(baseUrl: string, pathSuffix: string): string {
  return baseUrl.replace(/\/+$/, "") + pathSuffix;
}
