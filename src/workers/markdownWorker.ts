import {
  compileMarkdownRaw,
  type RawMarkdownCompileResult,
} from "../utils/markdownCompileCore";

export interface MarkdownWorkerRequest {
  id: number;
  markdown: string;
}

export type MarkdownWorkerResponse =
  | { id: number; ok: true; result: RawMarkdownCompileResult }
  | { id: number; ok: false; error: string };

self.onmessage = (e: MessageEvent<MarkdownWorkerRequest>) => {
  const { id, markdown } = e.data;
  try {
    const result = compileMarkdownRaw(markdown);
    const resp: MarkdownWorkerResponse = { id, ok: true, result };
    self.postMessage(resp);
  } catch (err) {
    const resp: MarkdownWorkerResponse = {
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
