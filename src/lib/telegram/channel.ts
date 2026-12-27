/**
 * Narrow Telegram Bot API transport. The destination is supplied only by
 * server configuration; callers cannot choose a chat ID per request.
 */
export type TelegramResult =
  | { status: "ok"; result: unknown }
  | { status: "rejected"; code: number; retryAfter?: number }
  | { status: "uncertain" };

type Fetcher = typeof fetch;

export class TelegramChannel {
  private readonly token: string;
  private readonly channel: string;
  private readonly fetcher: Fetcher;
  private readonly protectContent: boolean;

  constructor(config: { token: string; channel: string; fetcher?: Fetcher; protectContent?: boolean }) {
    if (!/^\d+:[A-Za-z0-9_-]+$/.test(config.token)) throw new Error("Invalid Telegram token configuration");
    if (!/^-100\d+$/.test(config.channel)) throw new Error("Configure a numeric Telegram channel ID");
    this.token = config.token;
    this.channel = config.channel;
    this.fetcher = config.fetcher ?? fetch;
    this.protectContent = config.protectContent === true;
  }

  private async call(method: string, payload: Record<string, unknown> = {}): Promise<TelegramResult> {
    try {
      const response = await this.fetcher(
        "https://api.telegram.org/bot" + this.token + "/" + method,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...payload, chat_id: this.channel }),
          signal: AbortSignal.timeout(15000),
          redirect: "error",
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (response.ok && data?.ok === true && "result" in data) {
        return { status: "ok", result: data.result };
      }
      if (data?.ok === false && Number.isInteger(data.error_code)
          && data.error_code >= 400 && data.error_code < 500) {
        const retryAfter = data.parameters?.retry_after;
        return {
          status: "rejected", code: data.error_code,
          ...(Number.isInteger(retryAfter) && retryAfter > 0 ? { retryAfter } : {}),
        };
      }
      return { status: "uncertain" };
    } catch {
      // Never expose or log the token-bearing URL, response body or exception.
      return { status: "uncertain" };
    }
  }

  private messageId(id: number) {
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid message ID");
    return { message_id: id };
  }

  sendText(text: string, buttons?: Array<{ label: string; url: string }>) {
    if (!text.trim() || text.length > 4096) throw new Error("Message must contain 1–4096 characters");
    return this.call("sendMessage", { text, ...(this.protectContent ? { protect_content: true } : {}), ...(buttons?.length ? { reply_markup: { inline_keyboard: buttons.map((b) => [{ text: b.label, url: b.url }]) } } : {}) });
  }

  async sendPhoto(png: Buffer, caption: string, buttons?: Array<{ label: string; url: string }>): Promise<TelegramResult> {
    if (!caption.trim() || caption.length > 1024) throw new Error("Caption must contain 1-1024 characters");
    if (png.length === 0 || png.length > 10 * 1024 * 1024) throw new Error("Photo must be 1 byte to 10MB");
    try {
      const form = new FormData();
      form.append("chat_id", this.channel);
      form.append("caption", caption);
      // Protected content: members cannot forward or save the post.
      form.append("protect_content", "true");
      if (buttons?.length) {
        form.append("reply_markup", JSON.stringify({
          inline_keyboard: buttons.map((b) => [{ text: b.label, url: b.url }]),
        }));
      }
      form.append("photo", new Blob([new Uint8Array(png)], { type: "image/png" }), "betgenius-card.png");
      const response = await this.fetcher(
        "https://api.telegram.org/bot" + this.token + "/sendPhoto",
        { method: "POST", body: form, signal: AbortSignal.timeout(30000), redirect: "error", cache: "no-store" },
      );
      const data = await response.json();
      if (response.ok && data?.ok === true && "result" in data) return { status: "ok", result: data.result };
      if (data?.ok === false && Number.isInteger(data.error_code) && data.error_code >= 400 && data.error_code < 500) {
        const retryAfter = data.parameters?.retry_after;
        return { status: "rejected", code: data.error_code,
          ...(Number.isInteger(retryAfter) && retryAfter > 0 ? { retryAfter } : {}) };
      }
      return { status: "uncertain" };
    } catch {
      return { status: "uncertain" };
    }
  }

  /** Read-only branding/protection check (getChat). */
  getChat() { return this.call("getChat"); }

  setTitle(title: string) {
    if (!title.trim() || title.length > 128) throw new Error("Title must contain 1-128 characters");
    return this.call("setChatTitle", { title });
  }

  setDescription(description: string) {
    if (description.length > 255) throw new Error("Description must be at most 255 characters");
    return this.call("setChatDescription", { description });
  }

  async setPhoto(png: Buffer): Promise<TelegramResult> {
    if (png.length === 0 || png.length > 10 * 1024 * 1024) throw new Error("Photo must be 1 byte to 10MB");
    try {
      const form = new FormData();
      form.append("chat_id", this.channel);
      form.append("photo", new Blob([new Uint8Array(png)], { type: "image/png" }), "betgenius-logo.png");
      const response = await this.fetcher(
        "https://api.telegram.org/bot" + this.token + "/setChatPhoto",
        { method: "POST", body: form, signal: AbortSignal.timeout(30000), redirect: "error", cache: "no-store" },
      );
      const data = await response.json();
      if (response.ok && data?.ok === true && "result" in data) return { status: "ok", result: data.result };
      if (data?.ok === false && Number.isInteger(data.error_code) && data.error_code >= 400 && data.error_code < 500) {
        return { status: "rejected", code: data.error_code };
      }
      return { status: "uncertain" };
    } catch {
      return { status: "uncertain" };
    }
  }

  editText(id: number, text: string) {
    if (!text.trim() || text.length > 4096) throw new Error("Message must contain 1–4096 characters");
    return this.call("editMessageText", { ...this.messageId(id), text });
  }

  pin(id: number) {
    return this.call("pinChatMessage", { ...this.messageId(id), disable_notification: true });
  }

  unpin(id: number) { return this.call("unpinChatMessage", this.messageId(id)); }
  delete(id: number) { return this.call("deleteMessage", this.messageId(id)); }
}
