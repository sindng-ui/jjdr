import type { SymbolKind } from "./domain";

export type QuickOpenMode = "files" | "symbols";
export type ShortcutGuideTabId = "code" | "control" | "terminal" | "workflows";
export type SymbolKindFilterGroup = "all" | "type" | "fn" | "member";

export interface WorkspaceSymbolMatch {
  name: string;
  scope: string;
  kind: SymbolKind;
  relative_path: string;
  line: number;
  col: number;
  is_definition: boolean;
  is_partial: boolean;
  score: number;
  preview: string;
}

export type SymbolReferenceRole =
  | "definition"
  | "declaration"
  | "call"
  | "type_ref"
  | "import"
  | "write"
  | "read";

export interface SymbolReferenceMatch {
  relative_path: string;
  line: number;
  col: number;
  role: SymbolReferenceRole;
  line_text: string;
  enclosing_name: string | null;
  enclosing_scope: string | null;
  enclosing_kind: SymbolKind | null;
  enclosing_line: number | null;
}

export interface SymbolReferenceResult {
  symbol_name: string;
  references: SymbolReferenceMatch[];
  truncated: boolean;
  elapsed_ms: number;
}

export interface CallHierarchyItem {
  name: string;
  scope: string;
  kind: SymbolKind;
  relative_path: string;
  line: number;
  call_line: number;
  preview: string;
}

export interface CallHierarchyResult {
  symbol_name: string;
  direction: "incoming" | "outgoing";
  items: CallHierarchyItem[];
  truncated: boolean;
  elapsed_ms: number;
}

export interface SymbolHoverInfo {
  name: string;
  scope: string;
  kind: SymbolKind;
  relative_path: string;
  line: number;
  signature: string;
  doc_comment: string | null;
  total_definitions: number;
}

export interface ContextLineItem {
  line: number;
  text: string;
}

export interface ContextLinesResult {
  abs_path: string;
  start_line: number;
  end_line: number;
  lines: ContextLineItem[];
}

export interface FileDiffGutterResult {
  added: Array<[number, number]>;
  modified: Array<[number, number]>;
  is_untracked: boolean;
}
