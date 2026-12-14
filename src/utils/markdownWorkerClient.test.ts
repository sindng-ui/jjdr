import { afterEach, describe, expect, it, vi } from "vitest";
import { compileMarkdownRaw } from "./markdownCompileCore";
import { renderMarkdownDocument } from "./markdownRenderer";
import {
  MARKDOWN_WORKER_THRESHOLD_BYTES,
  renderMarkdownDocumentAsync,
  terminateMarkdownWorker,
} from "./markdownWorkerClient";

describe("markdownWorkerClient", () => {
  afterEach(() => {
    terminateMarkdownWorker();
    vi.unstubAllGlobals();
  });

  it("renders small documents (< 32KB) synchronously with exact parity to renderMarkdownDocument", async () => {
    const md = "# Hello\n\n```ts\nconst x = 1;\n```\n\n```mermaid\ngraph TD;\nA-->B;\n```";
    expect(md.length).toBeLessThan(MARKDOWN_WORKER_THRESHOLD_BYTES);
    const asyncRes = await renderMarkdownDocumentAsync(md);
    const syncRes = renderMarkdownDocument(md);
    expect(asyncRes).toEqual(syncRes);
  });

  it("falls back cleanly to synchronous rendering for >= 32KB documents when Worker is unavailable", async () => {
    vi.stubGlobal("Worker", undefined);
    const largeMd = `# Large Doc\n\n${"Paragraph line with **bold** and `code`.\n\n".repeat(900)}`;
    expect(largeMd.length).toBeGreaterThanOrEqual(MARKDOWN_WORKER_THRESHOLD_BYTES);
    const asyncRes = await renderMarkdownDocumentAsync(largeMd);
    const syncRes = renderMarkdownDocument(largeMd);
    expect(asyncRes).toEqual(syncRes);
  });

  it("rejects immediately with AbortError when signal is already aborted", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(renderMarkdownDocumentAsync("# Hi", ctrl.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("offloads >= 32KB documents to Web Worker and honors AbortSignal while in-flight", async () => {
    let lastPosted: { id: number; markdown: string } | null = null;
    let instanceCount = 0;
    let terminated = false;

    class MockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      constructor() {
        instanceCount += 1;
      }
      postMessage(msg: { id: number; markdown: string }) {
        lastPosted = msg;
      }
      terminate() {
        terminated = true;
      }
    }

    vi.stubGlobal("Worker", MockWorker);
    const largeMd = `# Worker Doc\n\n${"Line of content for worker offload test.\n".repeat(1000)}`;
    expect(largeMd.length).toBeGreaterThanOrEqual(MARKDOWN_WORKER_THRESHOLD_BYTES);

    // 1. Complete a worker job and verify output parity with sync renderer
    const p1 = renderMarkdownDocumentAsync(largeMd);
    expect(instanceCount).toBe(1);
    expect(lastPosted).not.toBeNull();
    // Simulate worker response using compileMarkdownRaw
    const raw = compileMarkdownRaw(lastPosted!.markdown);
    // Find the created worker via the singleton by triggering another check: capture worker ref cleanly
    terminateMarkdownWorker();
    expect(terminated).toBe(true);
    await expect(p1).rejects.toThrow("Markdown worker terminated");

    // 2. Test full round-trip + abort with captured worker reference
    let activeWorker: MockWorker | null = null;
    class CapturingWorker extends MockWorker {
      constructor() {
        super();
        activeWorker = this;
      }
    }
    vi.stubGlobal("Worker", CapturingWorker);

    const p2 = renderMarkdownDocumentAsync(largeMd);
    expect(activeWorker).not.toBeNull();
    activeWorker!.onmessage?.({
      data: { id: lastPosted!.id, ok: true, result: raw },
    } as MessageEvent);
    const workerRes = await p2;
    expect(workerRes).toEqual(renderMarkdownDocument(largeMd));

    // 3. Abort an in-flight worker job
    const ctrl = new AbortController();
    const p3 = renderMarkdownDocumentAsync(largeMd, ctrl.signal);
    ctrl.abort();
    await expect(p3).rejects.toMatchObject({ name: "AbortError" });
  });
});
