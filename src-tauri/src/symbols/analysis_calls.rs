use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use tree_sitter::{Node, Point};

use crate::symbols::analysis::{find_symbol_references, is_analysis_gen_current, next_analysis_gen};
use crate::symbols::parser::{
    detect_symbol_lang, ReusableSymbolParser, MAX_INDEXABLE_FILE_BYTES,
};
use crate::symbols::store::SymbolIndexStore;
use crate::symbols::types::{
    CallHierarchyItem, CallHierarchyResult, SymbolHoverInfo, SymbolKind,
};

static HOVER_GEN: AtomicU64 = AtomicU64::new(0);

/// On-demand Call Hierarchy (`incoming` callers or `outgoing` callees).
#[allow(clippy::too_many_arguments)]
pub async fn get_call_hierarchy(
    store: &SymbolIndexStore,
    project_id: &str,
    repo_path: &str,
    root_path: String,
    rel_path: String,
    line: u32,
    symbol_name: String,
    direction: String,
) -> CallHierarchyResult {
    let started = Instant::now();
    let dir = if direction.eq_ignore_ascii_case("outgoing") {
        "outgoing".to_string()
    } else {
        "incoming".to_string()
    };

    if dir == "incoming" {
        let refs = find_symbol_references(root_path, symbol_name.clone(), 200).await;
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        for r in refs.references {
            if r.role == "definition" || r.role == "import" {
                continue;
            }
            let Some(enc_name) = r.enclosing_name else {
                continue;
            };
            let enc_line = r.enclosing_line.unwrap_or(r.line);
            if !seen.insert((r.relative_path.clone(), enc_line, enc_name.clone())) {
                continue;
            }
            items.push(CallHierarchyItem {
                name: enc_name,
                scope: r.enclosing_scope.unwrap_or_default(),
                kind: r.enclosing_kind.unwrap_or(SymbolKind::Function),
                relative_path: r.relative_path,
                line: enc_line,
                call_line: r.line,
                preview: r.line_text,
            });
        }
        return CallHierarchyResult {
            symbol_name,
            direction: dir,
            items,
            truncated: refs.truncated,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
    }

    // Outgoing calls: parse single file AST around `line`, then batch-lookup callees in 1 pass
    let (my_gen, _cancel_rx) = next_analysis_gen();
    let root_c = root_path.clone();
    let rel_c = rel_path.clone();
    let called_tokens: Vec<(String, u32)> = tokio::task::spawn_blocking(move || {
        if !is_analysis_gen_current(my_gen) {
            return Vec::new();
        }
        let Some(lang) = detect_symbol_lang(&rel_c) else {
            return Vec::new();
        };
        let full = Path::new(&root_c).join(&rel_c);
        let Ok(meta) = std::fs::metadata(&full) else {
            return Vec::new();
        };
        if !meta.is_file() || meta.len() > MAX_INDEXABLE_FILE_BYTES * 4 {
            return Vec::new();
        }
        let Ok(bytes) = std::fs::read(&full) else {
            return Vec::new();
        };
        let mut parser = ReusableSymbolParser::new();
        let Some(tree) = parser.parse_tree(lang, &bytes) else {
            return Vec::new();
        };
        let pt = Point::new(line.saturating_sub(1) as usize, 0);
        let mut cur = tree.root_node().descendant_for_point_range(pt, pt);
        let mut fn_node = None;
        while let Some(n) = cur {
            if matches!(
                n.kind(),
                "method_declaration"
                    | "constructor_declaration"
                    | "function_definition"
                    | "function_declaration"
                    | "method_definition"
                    | "function_item"
            ) {
                fn_node = Some(n);
                break;
            }
            cur = n.parent();
        }
        let Some(target) = fn_node else {
            return Vec::new();
        };
        let mut calls = Vec::new();
        let mut seen = HashSet::new();
        collect_outgoing_calls(target, &bytes, &mut seen, &mut calls, 0);
        calls
    })
    .await
    .unwrap_or_default();

    if !is_analysis_gen_current(my_gen) || called_tokens.is_empty() {
        return CallHierarchyResult {
            symbol_name,
            direction: dir,
            items: Vec::new(),
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
    }

    let queries: Vec<(String, u32)> = called_tokens.into_iter().take(40).collect();
    let batch = store
        .lookup_definitions_batch(
            project_id,
            repo_path,
            Some(&root_path),
            &rel_path,
            queries,
        )
        .await;

    let items = batch
        .into_iter()
        .map(|(call_line, top)| CallHierarchyItem {
            name: top.name,
            scope: top.scope,
            kind: top.kind,
            relative_path: top.relative_path,
            line: top.line,
            call_line,
            preview: top.preview,
        })
        .collect();

    CallHierarchyResult {
        symbol_name,
        direction: dir,
        items,
        truncated: false,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

fn collect_outgoing_calls(
    node: Node,
    src: &[u8],
    seen: &mut HashSet<String>,
    out: &mut Vec<(String, u32)>,
    depth: usize,
) {
    if depth > 48 || out.len() >= 60 {
        return;
    }
    if matches!(
        node.kind(),
        "call_expression" | "invocation_expression" | "call"
    ) {
        if let Some(func) = node
            .child_by_field_name("function")
            .or_else(|| node.named_child(0))
        {
            if let Ok(raw) = func.utf8_text(src) {
                let token = raw
                    .trim()
                    .rsplit(['.', ':', '>'])
                    .next()
                    .unwrap_or("")
                    .trim();
                if token.len() >= 2
                    && token
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_')
                    && seen.insert(token.to_string())
                {
                    out.push((token.to_string(), (node.start_position().row + 1) as u32));
                }
            }
        }
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        collect_outgoing_calls(child, src, seen, out, depth + 1);
    }
}

/// On-demand Hover preview (`Ctrl+Hover`): resolves top definition + signature + preceding doc comment
/// with dedicated monotonic cancellation (`HOVER_GEN`) and zero wasted preview I/O on discarded candidates.
#[allow(clippy::too_many_arguments)]
pub async fn get_symbol_hover_info(
    store: &SymbolIndexStore,
    project_id: &str,
    repo_path: &str,
    worktree_path: Option<&str>,
    current_rel_path: &str,
    current_line: u32,
    symbol_name: &str,
    qualifier: Option<&str>,
) -> Option<SymbolHoverInfo> {
    let my_gen = HOVER_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let matches = store
        .lookup_definitions_opts(
            project_id,
            repo_path,
            worktree_path,
            current_rel_path,
            current_line,
            symbol_name,
            qualifier,
            5,
            false,
        )
        .await;
    if HOVER_GEN.load(Ordering::Relaxed) != my_gen {
        return None;
    }
    let total = matches.len();
    let top = matches.into_iter().next()?;
    let root_str = worktree_path
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(repo_path)
        .to_string();
    let rel_clone = top.relative_path.clone();
    let target_line = top.line;

    let (signature, doc_comment) = tokio::task::spawn_blocking(move || {
        if HOVER_GEN.load(Ordering::Relaxed) != my_gen {
            return (String::new(), None);
        }
        read_signature_and_doc(Path::new(&root_str), &rel_clone, target_line)
    })
    .await
    .unwrap_or_else(|_| (top.preview.clone(), None));

    if HOVER_GEN.load(Ordering::Relaxed) != my_gen {
        return None;
    }

    Some(SymbolHoverInfo {
        name: top.name,
        scope: top.scope,
        kind: top.kind,
        relative_path: top.relative_path,
        line: top.line,
        signature: if signature.is_empty() {
            top.preview
        } else {
            signature
        },
        doc_comment,
        total_definitions: total,
    })
}

fn read_signature_and_doc(root: &Path, rel_path: &str, line_no: u32) -> (String, Option<String>) {
    let full = root.join(rel_path);
    if let Ok(meta) = std::fs::metadata(&full) {
        if meta.len() > 4 * 1024 * 1024 {
            return (String::new(), None);
        }
    }
    let Ok(file) = File::open(&full) else {
        return (String::new(), None);
    };
    let mut reader = BufReader::new(file);
    let start_read = line_no.saturating_sub(12).max(1) as usize;
    let end_read = (line_no + 3) as usize;
    let mut window: Vec<(usize, String)> = Vec::with_capacity(16);
    let mut buf = Vec::with_capacity(256);
    let mut ln = 0usize;
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).unwrap_or(0);
        if n == 0 {
            break;
        }
        ln += 1;
        if ln > end_read {
            break;
        }
        if ln >= start_read {
            let text = String::from_utf8_lossy(&buf)
                .trim_end_matches(['\r', '\n'])
                .to_string();
            window.push((ln, text));
        }
    }

    let sig_lines: Vec<String> = window
        .iter()
        .filter(|(ln, _)| *ln >= line_no as usize && *ln <= (line_no + 2) as usize)
        .map(|(_, t)| t.trim_end().to_string())
        .collect();
    let signature = sig_lines.join("\n").trim().to_string();

    let mut doc_rev: Vec<String> = Vec::new();
    for (ln, text) in window.iter().rev() {
        if *ln >= line_no as usize {
            continue;
        }
        let t = text.trim();
        if t.starts_with("///")
            || t.starts_with("//")
            || t.starts_with("/**")
            || t.starts_with('*')
            || t.starts_with("*/")
            || t.starts_with('#')
        {
            doc_rev.push(t.to_string());
            if doc_rev.len() >= 8 {
                break;
            }
        } else if !t.is_empty() && !t.starts_with('[') && !t.starts_with('@') {
            break;
        }
    }
    doc_rev.reverse();
    let doc_comment = if doc_rev.is_empty() {
        None
    } else {
        Some(doc_rev.join("\n"))
    };
    (signature, doc_comment)
}
