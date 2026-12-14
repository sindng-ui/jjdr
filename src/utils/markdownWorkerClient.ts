import type {
  MarkdownWorkerRequest,
  MarkdownWorkerResponse,
} from "../workers/markdownWorker";
import {
  finalizeRenderedMarkdown,
  renderMarkdownDocument,
  type MarkdownRenderResult,
} from "./markdownRenderer";

/** Documents >= 32KB offload `Marked` + syntax highlighting to a lazy Web Worker. */
export const MARKDOWN_WORKER_THRESHOLD_BYTES = 32 * 1024;
const WORKER_IDLE_TERMINATE_MS = 60_000;

interface PendingJob {
  resolve: (res: MarkdownRenderResult) => void;
  reject: (err: unknown) => void;
}

let workerInstance: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let nextReqId = 0;
const pendingJobs = new Map<number, PendingJob>();

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleTerminate(): void {
  clearIdleTimer();
  if (pendingJobs.size > 0) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (pendingJobs.size === 0) {
      terminateMarkdownWorker();
    }
  }, WORKER_IDLE_TERMINATE_MS);
}

export function terminateMarkdownWorker(): void {
  clearIdleTimer();
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  if (pendingJobs.size > 0) {
    const err = new Error("Markdown worker terminated");
    for (const job of pendingJobs.values()) {
      job.reject(err);
    }
    pendingJobs.clear();
  }
}

function getOrCreateWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  if (workerInstance) return workerInstance;
  try {
    const w = new Worker(
      new URL("../workers/markdownWorker.ts", import.meta.url),
      { type: "module" }
    );
    w.onmessage = (e: MessageEvent<MarkdownWorkerResponse>) => {
      const msg = e.data;
      const pending = pendingJobs.get(msg.id);
      if (!pending) return;
      pendingJobs.delete(msg.id);
      if (msg.ok) {
        try {
          pending.resolve(finalizeRenderedMarkdown(msg.result));
        } catch (err) {
          pending.reject(err);
        }
      } else {
        pending.reject(new Error(msg.error));
      }
      scheduleIdleTerminate();
    };
    w.onerror = () => {
      terminateMarkdownWorker();
    };
    workerInstance = w;
    return w;
  } catch {
    return null;
  }
}

/**
 * Renders Markdown asynchronously:
 * - Small/medium documents (`< 32KB`) render synchronously on the main thread (0ms worker overhead).
 * - Large documents (`>= 32KB`) compile `Marked` + syntax highlighting inside a lazy Web Worker
 *   that auto-terminates after 60s idle, then run `DOMPurify` on the main thread.
 */
export function renderMarkdownDocumentAsync(
  markdown: string,
  signal?: AbortSignal
): Promise<MarkdownRenderResult> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  if (markdown.length < MARKDOWN_WORKER_THRESHOLD_BYTES) {
    return Promise.resolve(renderMarkdownDocument(markdown));
  }
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(renderMarkdownDocument(markdown));
  }

  clearIdleTimer();
  const id = ++nextReqId;
  return new Promise<MarkdownRenderResult>((resolve, reject) => {
    const onAbort = () => {
      if (pendingJobs.delete(id)) {
        reject(new DOMException("Aborted", "AbortError"));
        scheduleIdleTerminate();
      }
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    pendingJobs.set(id, {
      resolve: (res) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(res);
      },
      reject: (err) => {
        signal?.removeEventListener("abort", onAbort);
        reject(err);
      },
    });

    const req: MarkdownWorkerRequest = { id, markdown };
    worker.postMessage(req);
  });
}
