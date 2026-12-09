use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

use crate::git::inspect::normalize_path;
use crate::symbols::ranking::{read_line_preview, CandidateSymbol};
use crate::symbols::store::{now_epoch_millis, SymbolIndexStore};
use crate::symbols::types::{SymbolKind, WorkspaceSymbolMatch};

impl SymbolIndexStore {
    /// Workspace-wide fuzzy symbol search (Ctrl+T / Ctrl+P `#symbol`) over resident Base + Worktree Delta.
    /// Zero extra persistent RAM: scans unique interner keys and ranks Top-K via `select_nth_unstable_by`.
    #[allow(clippy::too_many_arguments)]
    pub async fn search_workspace_symbols(
        &self,
        project_id: &str,
        repo_path: &str,
        worktree_path: Option<&str>,
        query: &str,
        kind_filter: Option<&str>,
        limit: usize,
    ) -> Vec<WorkspaceSymbolMatch> {
        let q_raw = query.trim();
        let cap = limit.clamp(1, 80);

        let effective_root_str = worktree_path
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(repo_path);
        let norm_repo = normalize_path(repo_path);
        let norm_wt = {
            let n = normalize_path(effective_root_str);
            if n == norm_repo {
                None
            } else {
                Some(n)
            }
        };

        if let Some(wt_str) = worktree_path {
            let _ = self.ensure_worktree_delta(project_id, repo_path, wt_str).await;
        }

        // Split optional `Scope::Name` or `Scope.Name`
        let (scope_query, name_query): (Option<String>, String) =
            if let Some((sq, nq)) = q_raw.rsplit_once("::").or_else(|| q_raw.rsplit_once('.')) {
                let sq_t = sq.trim();
                let nq_t = nq.trim();
                if !sq_t.is_empty() && !nq_t.is_empty() {
                    (Some(sq_t.to_ascii_lowercase()), nq_t.to_string())
                } else {
                    (None, q_raw.to_string())
                }
            } else {
                (None, q_raw.to_string())
            };
        let name_lower = name_query.to_ascii_lowercase();
        let kind_group = kind_filter.unwrap_or("all").to_ascii_lowercase();

        let mut scored: Vec<(i32, CandidateSymbol)> = Vec::with_capacity(cap * 4);
        {
            let entries = self.entries.read().await;
            if let Some(entry) = entries.get(project_id) {
                entry
                    .last_accessed
                    .store(now_epoch_millis(), Ordering::Relaxed);
                let delta_opt = norm_wt.as_deref().and_then(|k| entry.worktree_deltas.get(k));

                for (&nid, indices) in &entry.by_name {
                    let sym_name = entry.interner.get(nid);
                    let name_score = if name_lower.is_empty() {
                        10
                    } else {
                        match score_symbol_fuzzy(sym_name, &name_query, &name_lower) {
                            Some(s) => s,
                            None => continue,
                        }
                    };

                    for &sym_idx in indices {
                        let sym = entry.symbols[sym_idx as usize];
                        let kind = SymbolKind::from_u8(sym.kind);
                        if !matches_kind_filter(kind, &kind_group) {
                            continue;
                        }
                        let rel = entry.interner.get(sym.file_id);
                        if let Some(delta) = delta_opt {
                            if delta.overridden_files.contains(rel)
                                || delta.deleted_files.contains(rel)
                            {
                                continue;
                            }
                        }
                        let sc = entry.interner.get(sym.scope_id);
                        let mut total_score = name_score;
                        if let Some(ref sq) = scope_query {
                            if sc.to_ascii_lowercase().contains(sq) {
                                total_score += 80;
                            } else {
                                continue;
                            }
                        }
                        if sym.is_definition() {
                            total_score += 18;
                        }
                        if matches!(
                            kind,
                            SymbolKind::Class
                                | SymbolKind::Struct
                                | SymbolKind::Interface
                                | SymbolKind::Trait
                                | SymbolKind::Enum
                                | SymbolKind::Record
                        ) {
                            total_score += 12;
                        }
                        scored.push((
                            total_score,
                            CandidateSymbol {
                                name: sym_name.to_string(),
                                scope: sc.to_string(),
                                kind,
                                relative_path: rel.to_string(),
                                line: sym.line,
                                col: sym.col,
                                is_definition: sym.is_definition(),
                                is_partial: sym.is_partial(),
                            },
                        ));
                    }
                }

                if let Some(delta) = delta_opt {
                    for (sym_name, list) in &delta.symbols_by_name {
                        let name_score = if name_lower.is_empty() {
                            12
                        } else {
                            match score_symbol_fuzzy(sym_name, &name_query, &name_lower) {
                                Some(s) => s,
                                None => continue,
                            }
                        };
                        for c in list {
                            if !matches_kind_filter(c.kind, &kind_group) {
                                continue;
                            }
                            let mut total_score = name_score;
                            if let Some(ref sq) = scope_query {
                                if c.scope.to_ascii_lowercase().contains(sq) {
                                    total_score += 80;
                                } else {
                                    continue;
                                }
                            }
                            if c.is_definition {
                                total_score += 18;
                            }
                            scored.push((
                                total_score,
                                CandidateSymbol {
                                    name: c.name.clone(),
                                    scope: c.scope.clone(),
                                    kind: c.kind,
                                    relative_path: c.relative_path.clone(),
                                    line: c.line,
                                    col: c.col,
                                    is_definition: c.is_definition,
                                    is_partial: c.is_partial,
                                },
                            ));
                        }
                    }
                }
            }
        }

        if scored.is_empty() {
            return Vec::new();
        }

        let root_path = PathBuf::from(effective_root_str);
        tokio::task::spawn_blocking(move || {
            let cmp = |a: &(i32, CandidateSymbol), b: &(i32, CandidateSymbol)| {
                b.0.cmp(&a.0)
                    .then_with(|| a.1.name.len().cmp(&b.1.name.len()))
                    .then_with(|| a.1.relative_path.cmp(&b.1.relative_path))
                    .then_with(|| a.1.line.cmp(&b.1.line))
            };
            let take_n = (cap * 2).min(scored.len());
            if scored.len() > take_n {
                scored.select_nth_unstable_by(take_n, cmp);
                scored.truncate(take_n);
            }
            scored.sort_by(cmp);

            let mut seen = HashSet::new();
            let mut out = Vec::with_capacity(cap);
            for (score, c) in scored {
                if !seen.insert((c.relative_path.clone(), c.line, c.name.clone())) {
                    continue;
                }
                let preview = read_line_preview(&root_path, &c.relative_path, c.line);
                out.push(WorkspaceSymbolMatch {
                    name: c.name,
                    scope: c.scope,
                    kind: c.kind,
                    relative_path: c.relative_path,
                    line: c.line,
                    col: c.col,
                    is_definition: c.is_definition,
                    is_partial: c.is_partial,
                    score,
                    preview,
                });
                if out.len() >= cap {
                    break;
                }
            }
            out
        })
        .await
        .unwrap_or_default()
    }
}

pub(crate) fn matches_kind_filter(kind: SymbolKind, group: &str) -> bool {
    match group {
        "" | "all" => true,
        "type" | "types" => matches!(
            kind,
            SymbolKind::Class
                | SymbolKind::Struct
                | SymbolKind::Interface
                | SymbolKind::Record
                | SymbolKind::Enum
                | SymbolKind::Trait
                | SymbolKind::TypeAlias
                | SymbolKind::Namespace
                | SymbolKind::Module
        ),
        "fn" | "function" | "functions" => matches!(
            kind,
            SymbolKind::Function | SymbolKind::Method | SymbolKind::Constructor | SymbolKind::Macro
        ),
        "member" | "members" => matches!(
            kind,
            SymbolKind::Property
                | SymbolKind::Field
                | SymbolKind::EnumMember
                | SymbolKind::Constant
                | SymbolKind::Event
                | SymbolKind::Delegate
        ),
        _ => true,
    }
}

/// Fast CamelCase / prefix / substring / subsequence fuzzy scorer for symbol names.
pub(crate) fn score_symbol_fuzzy(name: &str, query_raw: &str, query_lower: &str) -> Option<i32> {
    if query_lower.is_empty() {
        return Some(10);
    }
    let name_lower = name.to_ascii_lowercase();
    if name == query_raw {
        return Some(220);
    }
    if name_lower == query_lower {
        return Some(200);
    }
    if name_lower.starts_with(query_lower) {
        return Some(165 - (name.len().saturating_sub(query_lower.len()) as i32).min(40));
    }
    if let Some(pos) = name_lower.find(query_lower) {
        let boundary_bonus = if pos == 0
            || name.as_bytes().get(pos.saturating_sub(1)) == Some(&b'_')
            || name
                .as_bytes()
                .get(pos)
                .is_some_and(|b| b.is_ascii_uppercase())
        {
            24
        } else {
            0
        };
        return Some(120 + boundary_bonus - (pos as i32).min(30));
    }

    // Subsequence match with CamelCase / word-boundary bonus
    let mut q_iter = query_lower.bytes().peekable();
    let mut score = 50i32;
    let mut prev_matched = false;
    let bytes = name.as_bytes();
    for (idx, &b) in bytes.iter().enumerate() {
        let Some(&qb) = q_iter.peek() else {
            break;
        };
        if b.to_ascii_lowercase() == qb {
            q_iter.next();
            if idx == 0
                || b.is_ascii_uppercase()
                || bytes.get(idx.saturating_sub(1)) == Some(&b'_')
            {
                score += 18;
            }
            if prev_matched {
                score += 10;
            }
            prev_matched = true;
        } else {
            prev_matched = false;
        }
    }
    if q_iter.peek().is_none() {
        Some(score - (name.len() as i32 / 3).min(25))
    } else {
        None
    }
}
