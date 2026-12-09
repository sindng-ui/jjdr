import { invoke } from "@tauri-apps/api/core";
import type {
  IncludeResolveResult,
  SymbolMatch,
  WorkspaceTextSearchResult,
} from "../types/domain";
import type {
  CallHierarchyResult,
  ContextLinesResult,
  FileDiffGutterResult,
  SymbolHoverInfo,
  SymbolReferenceResult,
  WorkspaceSymbolMatch,
} from "../types/codeIntelligence";

export async function searchWorkspaceSymbols(params: {
  projectId: string;
  worktreePath?: string | null;
  query: string;
  kindFilter?: string | null;
  limit?: number;
}): Promise<WorkspaceSymbolMatch[]> {
  return invoke<WorkspaceSymbolMatch[]>("search_workspace_symbols", {
    projectId: params.projectId,
    worktreePath: params.worktreePath ?? null,
    query: params.query,
    kindFilter: params.kindFilter ?? null,
    limit: params.limit ?? 60,
  });
}

export async function resolveImportPath(
  rootPath: string,
  currentRelPath: string,
  importTarget: string
): Promise<IncludeResolveResult | null> {
  return invoke<IncludeResolveResult | null>("resolve_import_path", {
    rootPath,
    currentRelPath,
    importTarget,
  });
}

export async function resolveCompanionFile(
  rootPath: string,
  currentRelPath: string
): Promise<IncludeResolveResult | null> {
  return invoke<IncludeResolveResult | null>("resolve_companion_file_cmd", {
    rootPath,
    currentRelPath,
  });
}

export async function searchWorkspaceTextV2(params: {
  rootPath: string;
  query: string;
  useRegex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  maxResults?: number;
  includeGlobs?: string | null;
  excludeGlobs?: string | null;
  scopeMode?: "all" | "git_diff";
  codeOnly?: boolean;
}): Promise<WorkspaceTextSearchResult> {
  return invoke<WorkspaceTextSearchResult>("search_workspace_text", {
    rootPath: params.rootPath,
    query: params.query,
    useRegex: params.useRegex ?? false,
    caseSensitive: params.caseSensitive ?? false,
    wholeWord: params.wholeWord ?? false,
    maxResults: params.maxResults ?? 400,
    includeGlobs: params.includeGlobs?.trim() || null,
    excludeGlobs: params.excludeGlobs?.trim() || null,
    scopeMode: params.scopeMode ?? "all",
    codeOnly: params.codeOnly ?? false,
  });
}

export async function readFileContextLines(
  absPath: string,
  centerLine: number,
  radius = 8
): Promise<ContextLinesResult> {
  return invoke<ContextLinesResult>("read_file_context_lines", {
    absPath,
    centerLine,
    radius,
  });
}

export async function getFileDiffGutter(
  rootPath: string,
  relativePath: string
): Promise<FileDiffGutterResult> {
  return invoke<FileDiffGutterResult>("get_file_diff_gutter", {
    rootPath,
    relativePath,
  });
}

export async function listDirtyWorktreeFiles(
  rootPath: string
): Promise<string[]> {
  return invoke<string[]>("list_dirty_worktree_files", { rootPath });
}

export async function findSymbolReferences(params: {
  rootPath: string;
  symbolName: string;
  maxResults?: number;
}): Promise<SymbolReferenceResult> {
  return invoke<SymbolReferenceResult>("find_symbol_references", {
    rootPath: params.rootPath,
    symbolName: params.symbolName,
    maxResults: params.maxResults ?? 200,
  });
}

export async function getCallHierarchy(params: {
  projectId: string;
  rootPath: string;
  relPath: string;
  line: number;
  symbolName: string;
  direction: "incoming" | "outgoing";
}): Promise<CallHierarchyResult> {
  return invoke<CallHierarchyResult>("get_call_hierarchy", {
    projectId: params.projectId,
    rootPath: params.rootPath,
    relPath: params.relPath,
    line: params.line,
    symbolName: params.symbolName,
    direction: params.direction,
  });
}

export async function findSymbolImplementations(params: {
  rootPath: string;
  symbolName: string;
  maxResults?: number;
}): Promise<SymbolMatch[]> {
  return invoke<SymbolMatch[]>("find_symbol_implementations", {
    rootPath: params.rootPath,
    symbolName: params.symbolName,
    maxResults: params.maxResults ?? 60,
  });
}

export async function getSymbolHoverInfo(params: {
  projectId: string;
  worktreePath?: string | null;
  currentRelPath: string;
  currentLine: number;
  symbolName: string;
  qualifier?: string | null;
}): Promise<SymbolHoverInfo | null> {
  return invoke<SymbolHoverInfo | null>("get_symbol_hover_info", {
    projectId: params.projectId,
    worktreePath: params.worktreePath ?? null,
    currentRelPath: params.currentRelPath,
    currentLine: params.currentLine,
    symbolName: params.symbolName,
    qualifier: params.qualifier ?? null,
  });
}
