import { describe, expect, it } from "vitest";
import { createTerminalInputQueue } from "./xtermInputQueue";

describe("createTerminalInputQueue", () => {
  it("preserves strict FIFO order and coalesces plain Korean syllables while in-flight", async () => {
    const sent: string[] = [];
    const resolvers: Array<() => void> = [];

    const queue = createTerminalInputQueue((_ch, data) => {
      sent.push(data);
      return new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
    });

    queue.enqueue(1, "안");
    queue.enqueue(1, "녕");
    queue.enqueue(1, "하");
    queue.enqueue(1, "세");
    queue.enqueue(1, "요");

    // First syllable sent immediately; remaining 4 coalesced into a single ordered batch
    expect(sent).toEqual(["안"]);
    expect(resolvers).toHaveLength(1);

    resolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();

    expect(sent).toEqual(["안", "녕하세요"]);
    resolvers.shift()!();
    await Promise.resolve();
    queue.dispose();
  });

  it("never merges control keys (Enter, Shift+Enter, Esc, bracketed paste) with plain text", async () => {
    const sent: string[] = [];
    const resolvers: Array<() => void> = [];

    const queue = createTerminalInputQueue((_ch, data) => {
      sent.push(data);
      return new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
    });

    queue.enqueue(1, "가");
    queue.enqueue(1, "나");
    queue.enqueue(1, "\x1b[13;2u");
    queue.enqueue(1, "다");
    queue.enqueue(1, "\r");

    expect(sent).toEqual(["가"]);
    while (resolvers.length > 0) {
      resolvers.shift()!();
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(sent).toEqual(["가", "나", "\x1b[13;2u", "다", "\r"]);
    queue.dispose();
  });

  it("continues draining subsequent inputs even if one IPC call rejects", async () => {
    const sent: string[] = [];
    let attempt = 0;

    const queue = createTerminalInputQueue((_ch, data) => {
      sent.push(data);
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error("transient error"));
      }
      return Promise.resolve();
    });

    queue.enqueue(1, "첫");
    queue.enqueue(1, "째");
    await new Promise((r) => setTimeout(r, 10));

    expect(sent).toEqual(["첫", "째"]);
    queue.dispose();
  });

  it("applies getSubmitGapMs delay only when requested (e.g. Codex PasteBurst guard)", async () => {
    const sent: string[] = [];
    const queue = createTerminalInputQueue(
      (_ch, data) => {
        sent.push(data);
        return Promise.resolve();
      },
      {
        getSubmitGapMs: (_ch, prev, next) =>
          next === "\r" && prev.startsWith("\x1b[200~") ? 30 : 0,
      }
    );

    queue.enqueue(1, "\x1b[200~hello\x1b[201~");
    queue.enqueue(1, "\r");
    await Promise.resolve();
    await Promise.resolve();

    // Paste sent immediately, Enter held for 30ms gap
    expect(sent).toEqual(["\x1b[200~hello\x1b[201~"]);

    await new Promise((r) => setTimeout(r, 45));
    expect(sent).toEqual(["\x1b[200~hello\x1b[201~", "\r"]);
    queue.dispose();
  });
});
