use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

use tree_sitter::{Node, Point};

use crate::store::file_matcher::scan_directory_files;
use crate::symbols::parser::{
    detect_symbol_lang, ReusableSymbolParser, SymbolLang, MAX_INDEXABLE_FILE_BYTES,
};
use crate::symbols::types::{
    SymbolKind, SymbolMatch, SymbolReferenceMatch, SymbolReferenceResult,
};

pub use crate::symbols::analysis_calls::{get_call_hierarchy, get_symbol_hover_info};

static ANALYSIS_GEN: AtomicU64 = AtomicU64::new(0);
static ANALYSIS_CANCEL: std::sync::OnceLock<tokio::sync::watch::Sender<u64>> =
    std::sync::OnceLock::new();

fn analysis_cancel_tx() -> &'static tokio::sync::watch::Sender<u64> {
    ANALYSIS_CANCEL.get_or_init(|| {
        let (tx, _rx) = tokio::sync::watch::channel(0u64);
        tx
    })
}

pub(crate) fn next_analysis_gen() -> (u64, tokio::sync::watch::Receiver<u64>) {
    let g = ANALYSIS_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let tx = analysis_cancel_tx();
    tx.send_if_modified(|cur| {
        if g > *cur {
            *cur = g;
            true
        } else {
            false
        }
    });
    (g, tx.subscribe())
}

pub(crate) fn is_analysis_gen_current(my_gen: u64) -> bool {
    ANALYSIS_GEN.load(Ordering::Relaxed) == my_gen
}

fn is_comment_or_string_kind(kind: &str) -> bool {
    kind.contains("comment")
        || kind.contains("string")
        || kind == "char_literal"
        || kind == "raw_string_literal"
        || kind == "character_literal"
}

fn classify_node_role(node: Node, _lang: SymbolLang) -> &'static str {
    let mut cur = Some(node);
    let mut depth = 0;
    while let Some(n) = cur {
        let k = n.kind();
        if depth == 1 {
            if matches!(
                k,
                "class_declaration"
                    | "struct_declaration"
                    | "interface_declaration"
                    | "enum_declaration"
                    | "record_declaration"
                    | "method_declaration"
                    | "function_declaration"
                    | "function_definition"
                    | "function_item"
                    | "struct_item"
                    | "enum_item"
                    | "trait_item"
                    | "class_definition"
                    | "class_specifier"
                    | "struct_specifier"
            ) {
                if n.child_by_field_name("name").is_some_and(|nm| nm.id() == node.id()) {
                    return "definition";
                }
            }
            if matches!(
                k,
                "call_expression" | "invocation_expression" | "call" | "macro_invocation"
            ) {
                return "call";
            }
            if matches!(
                k,
                "member_expression"
                    | "member_access_expression"
                    | "field_expression"
                    | "attribute"
            ) {
                if let Some(parent) = n.parent() {
                    if matches!(
                        parent.kind(),
                        "call_expression" | "invocation_expression" | "call"
                    ) {
                        return "call";
                    }
                }
            }
        }
        if matches!(
            k,
            "import_statement"
                | "import_from_statement"
                | "using_directive"
                | "use_declaration"
                | "preproc_include"
        ) {
            return "import";
        }
        if matches!(
            k,
            "type_identifier"
                | "type_annotation"
                | "generic_name"
                | "base_list"
                | "base_class_clause"
                | "class_heritage"
        ) {
            return "type_ref";
        }
        if matches!(k, "assignment_expression" | "assignment") {
            if let Some(left) = n.child_by_field_name("left") {
                if left.start_byte() <= node.start_byte() && node.end_byte() <= left.end_byte() {
                    return "write";
                }
            }
        }
        cur = n.parent();
        depth += 1;
        if depth > 6 {
            break;
        }
    }
    "read"
}

fn find_enclosing_container(
    node: Node,
    src: &[u8],
) -> (Option<String>, Option<String>, Option<SymbolKind>, Option<u32>) {
    let mut cur = node.parent();
    let mut fn_info: Option<(String, SymbolKind, u32)> = None;
    let mut class_name: Option<String> = None;

    while let Some(n) = cur {
        let k = n.kind();
        if fn_info.is_none()
            && matches!(
                k,
                "method_declaration"
                    | "constructor_declaration"
                    | "function_definition"
                    | "function_declaration"
                    | "method_definition"
                    | "function_item"
            )
        {
            let name_opt = n
                .child_by_field_name("name")
                .or_else(|| n.child_by_field_name("declarator"))
                .and_then(|nm| nm.utf8_text(src).ok())
                .map(|s| {
                    s.split('(')
                        .next()
                        .unwrap_or(s)
                        .rsplit("::")
                        .next()
                        .unwrap_or(s)
                        .trim()
                        .to_string()
                })
                .filter(|s| !s.is_empty() && s.len() <= 80);
            if let Some(nm) = name_opt {
                let kind = if k.contains("method") || k.contains("constructor") {
                    SymbolKind::Method
                } else {
                    SymbolKind::Function
                };
                fn_info = Some((nm, kind, (n.start_position().row + 1) as u32));
            }
        } else if class_name.is_none()
            && matches!(
                k,
                "class_declaration"
                    | "struct_declaration"
                    | "interface_declaration"
                    | "record_declaration"
                    | "class_specifier"
                    | "struct_specifier"
                    | "class_definition"
                    | "impl_item"
                    | "struct_item"
                    | "trait_item"
            )
        {
            let cname = n
                .child_by_field_name("name")
                .or_else(|| n.child_by_field_name("type"))
                .and_then(|nm| nm.utf8_text(src).ok())
                .map(|s| s.split('<').next().unwrap_or(s).trim().to_string())
                .filter(|s| !s.is_empty() && s.len() <= 80);
            if cname.is_some() {
                class_name = cname;
            }
        }
        cur = n.parent();
    }

    if let Some((nm, kind, ln)) = fn_info {
        (Some(nm), class_name, Some(kind), Some(ln))
    } else if let Some(cn) = class_name {
        (Some(cn), None, Some(SymbolKind::Class), None)
    } else {
        (None, None, None, None)
    }
}

/// On-demand AST-verified Find All References (`Shift+F12`).
/// Zero persistent RAM: fast whole-word candidate discovery -> AST verification only on matched files.
pub async fn find_symbol_references(
    root_path: String,
    symbol_name: String,
    max_results: usize,
) -> SymbolReferenceResult {
    let started = Instant::now();
    let trimmed = symbol_name.trim().to_string();
    let cap = max_results.clamp(1, 300);
    if trimmed.is_empty() {
        return SymbolReferenceResult {
            symbol_name: trimmed,
            references: Vec::new(),
            truncated: false,
            elapsed_ms: 0,
        };
    }

    let (my_gen, _cancel_rx) = next_analysis_gen();
    let pattern = format!(r"\b{}\b", regex::escape(&trimmed));
    let Ok(re) = regex::Regex::new(&pattern) else {
        return SymbolReferenceResult {
            symbol_name: trimmed,
            references: Vec::new(),
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
    };
    let files = scan_directory_files(&root_path).await.unwrap_or_default();
    let root_fb = root_path.clone();
    let (raw_matches, mut truncated) = tokio::task::spawn_blocking(move || {
        scan_symbol_candidates_parallel(&root_fb, files, &re, cap, my_gen)
    })
    .await
    .unwrap_or_default();

    if raw_matches.is_empty() || ANALYSIS_GEN.load(Ordering::SeqCst) != my_gen {
        return SymbolReferenceResult {
            symbol_name: trimmed,
            references: Vec::new(),
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
    }

    // Group candidate matches by relative file (cap at 80 files for predictable latency)
    let mut by_file: HashMap<String, Vec<(u32, u16, usize, String)>> = HashMap::new();
    for (rel_path, line, col, byte_col, line_text) in raw_matches {
        if by_file.len() >= 80 && !by_file.contains_key(&rel_path) {
            truncated = true;
            continue;
        }
        by_file
            .entry(rel_path)
            .or_default()
            .push((line, col, byte_col, line_text));
    }

    let root_clone = root_path.clone();
    let sym_clone = trimmed.clone();
    let verified = tokio::task::spawn_blocking(move || {
        let root = Path::new(&root_clone);
        let mut parser = ReusableSymbolParser::new();
        let mut out = Vec::with_capacity(cap);

        'files: for (rel, items) in by_file {
            if ANALYSIS_GEN.load(Ordering::SeqCst) != my_gen {
                return Vec::new();
            }
            if out.len() >= cap {
                break 'files;
            }
            let Some(lang) = detect_symbol_lang(&rel) else {
                for (line, col, _byte_col, line_text) in items {
                    out.push(SymbolReferenceMatch {
                        relative_path: rel.clone(),
                        line,
                        col,
                        role: "read".to_string(),
                        line_text,
                        enclosing_name: None,
                        enclosing_scope: None,
                        enclosing_kind: None,
                        enclosing_line: None,
                    });
                    if out.len() >= cap {
                        break 'files;
                    }
                }
                continue;
            };

            let full = root.join(&rel);
            let Ok(bytes) = std::fs::read(&full) else {
                continue;
            };
            let Some(tree) = parser.parse_tree(lang, &bytes) else {
                continue;
            };
            let root_node = tree.root_node();

            for (line, col, byte_col, line_text) in items {
                let row = line.saturating_sub(1) as usize;
                let pt = Point::new(row, byte_col);
                let Some(mut node) = root_node.descendant_for_point_range(pt, pt) else {
                    continue;
                };
                // Skip comments & string literals
                let mut skip = false;
                let mut check = Some(node);
                while let Some(c) = check {
                    if is_comment_or_string_kind(c.kind()) {
                        skip = true;
                        break;
                    }
                    check = c.parent();
                }
                if skip {
                    continue;
                }
                if !node.is_named() {
                    if let Some(p) = node.parent() {
                        node = p;
                    }
                }
                let role = classify_node_role(node, lang);
                let (enc_name, enc_scope, enc_kind, enc_line) =
                    find_enclosing_container(node, &bytes);
                let _ = &sym_clone;
                out.push(SymbolReferenceMatch {
                    relative_path: rel.clone(),
                    line,
                    col,
                    role: role.to_string(),
                    line_text,
                    enclosing_name: enc_name,
                    enclosing_scope: enc_scope,
                    enclosing_kind: enc_kind,
                    enclosing_line: enc_line,
                });
                if out.len() >= cap {
                    break 'files;
                }
            }
        }

        out.sort_by(|a, b| {
            a.relative_path
                .cmp(&b.relative_path)
                .then_with(|| a.line.cmp(&b.line))
        });
        out
    })
    .await
    .unwrap_or_default();

    SymbolReferenceResult {
        symbol_name: trimmed,
        references: verified,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
    }
}

fn slice_line_preview(bytes: &[u8], line_no: u32) -> String {
    if line_no == 0 {
        return String::new();
    }
    let text = String::from_utf8_lossy(bytes);
    let Some(line) = text.lines().nth(line_no.saturating_sub(1) as usize) else {
        return String::new();
    };
    let trimmed = line.trim();
    match trimmed.char_indices().nth(140) {
        None => trimmed.to_string(),
        Some((byte_idx, _)) => {
            let mut s = String::with_capacity(byte_idx + 4);
            s.push_str(&trimmed[..byte_idx]);
            s.push('…');
            s
        }
    }
}

/// On-demand Go to Implementation (`Ctrl+F12`): finds concrete types inheriting/implementing `symbol_name`.
pub async fn find_symbol_implementations(
    root_path: String,
    symbol_name: String,
    max_results: usize,
) -> Vec<SymbolMatch> {
    let trimmed = symbol_name.trim().to_string();
    let cap = max_results.clamp(1, 80);
    if trimmed.is_empty() {
        return Vec::new();
    }

    let refs = find_symbol_references(root_path.clone(), trimmed.clone(), 200).await;
    let (my_gen, _cancel_rx) = next_analysis_gen();
    let unique_files: Vec<String> = refs
        .references
        .into_iter()
        .filter(|r| r.role == "type_ref" || r.role == "read")
        .map(|r| r.relative_path)
        .collect::<HashSet<_>>()
        .into_iter()
        .take(80)
        .collect();

    tokio::task::spawn_blocking(move || {
        let root = Path::new(&root_path);
        let mut parser = ReusableSymbolParser::new();
        let mut out = Vec::new();
        for rel in unique_files {
            if ANALYSIS_GEN.load(Ordering::Relaxed) != my_gen {
                return Vec::new();
            }
            let Some(lang) = detect_symbol_lang(&rel) else {
                continue;
            };
            let full = root.join(&rel);
            let Ok(meta) = std::fs::metadata(&full) else {
                continue;
            };
            if !meta.is_file() || meta.len() > MAX_INDEXABLE_FILE_BYTES {
                continue;
            }
            let Ok(bytes) = std::fs::read(&full) else {
                continue;
            };
            let parsed = parser.parse(lang, &bytes);
            for (type_name, bases) in &parsed.bases {
                if bases.iter().any(|b| b == &trimmed) {
                    if let Some(sym) = parsed.symbols.iter().find(|s| &s.name == type_name) {
                        let preview = slice_line_preview(&bytes, sym.line);
                        out.push(SymbolMatch {
                            name: sym.name.clone(),
                            scope: sym.scope.clone(),
                            kind: sym.kind,
                            relative_path: rel.clone(),
                            line: sym.line,
                            col: sym.col,
                            is_definition: sym.is_definition,
                            is_partial: sym.is_partial,
                            score: 100,
                            preview,
                        });
                        if out.len() >= cap {
                            return out;
                        }
                    }
                }
            }
        }
        out
    })
    .await
    .unwrap_or_default()
}

fn scan_symbol_candidates_parallel(
    root: &str,
    files: Vec<String>,
    re: &regex::Regex,
    max_matches: usize,
    my_gen: u64,
) -> (Vec<(String, u32, u16, usize, String)>, bool) {
    use std::sync::atomic::{AtomicBool, AtomicUsize};
    use std::sync::Mutex;
    use std::time::Duration;

    if files.is_empty() {
        return (Vec::new(), false);
    }
    let root_path = Path::new(root);
    let started = Instant::now();
    let timeout = Duration::from_secs(4);
    let found = AtomicUsize::new(0);
    let trunc = AtomicBool::new(false);
    let results: Mutex<Vec<(String, u32, u16, usize, String)>> =
        Mutex::new(Vec::with_capacity(max_matches.min(128)));

    let workers = 4usize.min(files.len());
    let chunk_size = files.len().div_ceil(workers);

    std::thread::scope(|s| {
        for chunk in files.chunks(chunk_size) {
            let found_ref = &found;
            let trunc_ref = &trunc;
            let res_ref = &results;
            s.spawn(move || {
                let mut local = Vec::new();
                for rel in chunk {
                    if ANALYSIS_GEN.load(Ordering::SeqCst) != my_gen {
                        return;
                    }
                    if started.elapsed() > timeout || found_ref.load(Ordering::Relaxed) >= max_matches {
                        trunc_ref.store(true, Ordering::Relaxed);
                        break;
                    }
                    let full = root_path.join(rel);
                    let Ok(meta) = std::fs::metadata(&full) else {
                        continue;
                    };
                    if !meta.is_file() || meta.len() > 512 * 1024 {
                        continue;
                    }
                    let Ok(bytes) = std::fs::read(&full) else {
                        continue;
                    };
                    if bytes.iter().take(4096).any(|&b| b == 0) {
                        continue;
                    }
                    let text = String::from_utf8_lossy(&bytes);
                    let mut per_file = 0usize;
                    for (idx, line) in text.lines().enumerate() {
                        if idx & 255 == 0
                            && (ANALYSIS_GEN.load(Ordering::Relaxed) != my_gen
                                || found_ref.load(Ordering::Relaxed) >= max_matches)
                        {
                            break;
                        }
                        if let Some(m) = re.find(line) {
                            let prev = found_ref.fetch_add(1, Ordering::Relaxed);
                            if prev >= max_matches {
                                trunc_ref.store(true, Ordering::Relaxed);
                                break;
                            }
                            let byte_col = m.start();
                            let col = line[..byte_col].chars().count().min(u16::MAX as usize) as u16;
                            let preview: String = line.trim().chars().take(180).collect();
                            local.push((rel.clone(), (idx + 1) as u32, col, byte_col, preview));
                            per_file += 1;
                            if per_file >= 40 {
                                break;
                            }
                        }
                    }
                }
                if !local.is_empty() {
                    if let Ok(mut g) = res_ref.lock() {
                        g.extend(local);
                    }
                }
            });
        }
    });

    if ANALYSIS_GEN.load(Ordering::SeqCst) != my_gen {
        return (Vec::new(), false);
    }
    let out = results.into_inner().unwrap_or_default();
    (out, trunc.load(Ordering::Relaxed))
}
