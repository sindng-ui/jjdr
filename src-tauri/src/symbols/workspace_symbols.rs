use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::git::inspect::normalize_path;
use crate::symbols::ranking::{read_line_preview, CandidateSymbol};
use crate::symbols::store::{now_epoch_millis, SymbolIndexStore};
use crate::symbols::types::{SymbolKind, WorkspaceSymbolMatch};

static WORKSPACE_SYMBOL_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Eq, PartialEq)]
enum HeapItem {
    Base(u32),
    Delta(CandidateSymbolKey),
}

#[derive(Clone, Eq, PartialEq)]
struct CandidateSymbolKey {
    name: String,
    scope: String,
    kind: u8,
    relative_path: String,
    line: u32,
    col: u16,
    is_definition: bool,
    is_partial: bool,
}

#[derive(Eq, PartialEq)]
struct ScoredRef {
    score: i32,
    name_len: usize,
    seq: u32,
    item: HeapItem,
}

impl Ord for ScoredRef {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.score
            .cmp(&other.score)
            .then_with(|| other.name_len.cmp(&self.name_len))
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

impl PartialOrd for ScoredRef {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

fn contains_ascii_ci(haystack: &str, needle_lower: &str) -> bool {
    let hb = haystack.as_bytes();
    let nb = needle_lower.as_bytes();
    if nb.is_empty() {
        return true;
    }
    if hb.len() < nb.len() {
        return false;
    }
    hb.windows(nb.len())
        .any(|w| w.iter().zip(nb).all(|(a, b)| a.to_ascii_lowercase() == *b))
}

fn find_ascii_ci(haystack: &str, needle_lower: &str) -> Option<usize> {
    let hb = haystack.as_bytes();
    let nb = needle_lower.as_bytes();
    if nb.is_empty() {
        return Some(0);
    }
    if hb.len() < nb.len() {
        return None;
    }
    hb.windows(nb.len())
        .position(|w| w.iter().zip(nb).all(|(a, b)| a.to_ascii_lowercase() == *b))
}

impl SymbolIndexStore {
    /// Workspace-wide fuzzy symbol search (Ctrl+T / Ctrl+P `#symbol`) over resident Base + Worktree Delta.
    /// Runs entirely off the Tokio runtime inside `spawn_blocking` with a bounded Top-K heap and monotonic cancellation.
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
        let my_gen = WORKSPACE_SYMBOL_GEN.fetch_add(1, Ordering::SeqCst) + 1;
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
        if WORKSPACE_SYMBOL_GEN.load(Ordering::Relaxed) != my_gen {
            return Vec::new();
        }

        let entry_arc = {
            let entries = self.entries.read().await;
            entries.get(project_id).cloned()
        };
        let Some(entry) = entry_arc else {
            return Vec::new();
        };
        entry
            .last_accessed
            .store(now_epoch_millis(), Ordering::Relaxed);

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
        let root_path = PathBuf::from(effective_root_str);

        tokio::task::spawn_blocking(move || {
            let heap_cap = (cap * 2).max(32);
            let mut heap: BinaryHeap<Reverse<ScoredRef>> = BinaryHeap::with_capacity(heap_cap + 1);
            let mut seq = 0u32;

            let deltas_guard = entry.worktree_deltas.read().ok();
            let delta_opt = norm_wt
                .as_deref()
                .and_then(|k| deltas_guard.as_ref().and_then(|g| g.get(k)));

            for (key_idx, (&nid, indices)) in entry.by_name.iter().enumerate() {
                if key_idx & 255 == 0 && WORKSPACE_SYMBOL_GEN.load(Ordering::Relaxed) != my_gen {
                    return Vec::new();
                }
                let sym_name = entry.interner.get(nid);
                let name_score = if name_lower.is_empty() {
                    10
                } else {
                    match score_symbol_fuzzy(sym_name, &name_query, &name_lower) {
                        Some(s) => s,
                        None => continue,
                    }
                };

                // Early skip if even maximum possible bonus cannot beat the weakest heap entry
                if heap.len() >= heap_cap {
                    if let Some(Reverse(min_entry)) = heap.peek() {
                        if name_score + 110 < min_entry.score {
                            continue;
                        }
                    }
                }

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
                        if contains_ascii_ci(sc, sq) {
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

                    seq = seq.wrapping_add(1);
                    let cand = ScoredRef {
                        score: total_score,
                        name_len: sym_name.len(),
                        seq,
                        item: HeapItem::Base(sym_idx),
                    };
                    if heap.len() < heap_cap {
                        heap.push(Reverse(cand));
                    } else if let Some(mut min_top) = heap.peek_mut() {
                        if cand > min_top.0 {
                            *min_top = Reverse(cand);
                        }
                    }
                }
            }

            if let Some(delta) = delta_opt {
                for (sym_name, list) in &delta.symbols_by_name {
                    if WORKSPACE_SYMBOL_GEN.load(Ordering::Relaxed) != my_gen {
                        return Vec::new();
                    }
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
                            if contains_ascii_ci(&c.scope, sq) {
                                total_score += 80;
                            } else {
                                continue;
                            }
                        }
                        if c.is_definition {
                            total_score += 18;
                        }
                        seq = seq.wrapping_add(1);
                        let cand = ScoredRef {
                            score: total_score,
                            name_len: c.name.len(),
                            seq,
                            item: HeapItem::Delta(CandidateSymbolKey {
                                name: c.name.clone(),
                                scope: c.scope.clone(),
                                kind: c.kind as u8,
                                relative_path: c.relative_path.clone(),
                                line: c.line,
                                col: c.col,
                                is_definition: c.is_definition,
                                is_partial: c.is_partial,
                            }),
                        };
                        if heap.len() < heap_cap {
                            heap.push(Reverse(cand));
                        } else if let Some(mut min_top) = heap.peek_mut() {
                            if cand > min_top.0 {
                                *min_top = Reverse(cand);
                            }
                        }
                    }
                }
            }

            if heap.is_empty() || WORKSPACE_SYMBOL_GEN.load(Ordering::Relaxed) != my_gen {
                return Vec::new();
            }

            // Materialize ONLY the final Top-K candidates
            let mut top: Vec<(i32, CandidateSymbol)> = heap
                .into_iter()
                .map(|Reverse(sr)| {
                    let cand = match sr.item {
                        HeapItem::Base(sym_idx) => {
                            let sym = entry.symbols[sym_idx as usize];
                            CandidateSymbol {
                                name: entry.interner.get(sym.name_id).to_string(),
                                scope: entry.interner.get(sym.scope_id).to_string(),
                                kind: SymbolKind::from_u8(sym.kind),
                                relative_path: entry.interner.get(sym.file_id).to_string(),
                                line: sym.line,
                                col: sym.col,
                                is_definition: sym.is_definition(),
                                is_partial: sym.is_partial(),
                            }
                        }
                        HeapItem::Delta(d) => CandidateSymbol {
                            name: d.name,
                            scope: d.scope,
                            kind: SymbolKind::from_u8(d.kind),
                            relative_path: d.relative_path,
                            line: d.line,
                            col: d.col,
                            is_definition: d.is_definition,
                            is_partial: d.is_partial,
                        },
                    };
                    (sr.score, cand)
                })
                .collect();

            drop(deltas_guard);

            top.sort_by(|a, b| {
                b.0.cmp(&a.0)
                    .then_with(|| a.1.name.len().cmp(&b.1.name.len()))
                    .then_with(|| a.1.relative_path.cmp(&b.1.relative_path))
                    .then_with(|| a.1.line.cmp(&b.1.line))
            });

            let mut seen = HashSet::new();
            let mut out = Vec::with_capacity(cap);
            for (score, c) in top {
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

/// Zero-allocation CamelCase / prefix / substring / subsequence fuzzy scorer for symbol names.
pub(crate) fn score_symbol_fuzzy(name: &str, query_raw: &str, query_lower: &str) -> Option<i32> {
    if query_lower.is_empty() {
        return Some(10);
    }
    if name.len() < query_lower.len() {
        return None;
    }
    if name == query_raw {
        return Some(220);
    }
    if name.eq_ignore_ascii_case(query_lower) {
        return Some(200);
    }
    if name.len() >= query_lower.len()
        && name.as_bytes()[..query_lower.len()].eq_ignore_ascii_case(query_lower.as_bytes())
    {
        return Some(165 - (name.len().saturating_sub(query_lower.len()) as i32).min(40));
    }
    if let Some(pos) = find_ascii_ci(name, query_lower) {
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
