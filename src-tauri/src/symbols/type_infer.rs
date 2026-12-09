use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use tree_sitter::Node;

use crate::symbols::parser::{
    detect_symbol_lang, ReusableSymbolParser, SymbolLang, MAX_INDEXABLE_FILE_BYTES,
};

const MAX_TYPE_INFER_CACHE_FILES: usize = 16;

struct CachedFileBindings {
    abs_path: String,
    mtime_secs: u64,
    /// variable name -> list of (1-based line, resolved type name)
    bindings: HashMap<String, Vec<(u32, String)>>,
}

static TYPE_INFER_CACHE: OnceLock<Mutex<Vec<CachedFileBindings>>> = OnceLock::new();

fn cache_mutex() -> &'static Mutex<Vec<CachedFileBindings>> {
    TYPE_INFER_CACHE.get_or_init(|| Mutex::new(Vec::with_capacity(MAX_TYPE_INFER_CACHE_FILES)))
}

fn clean_type_name(raw: &str) -> Option<String> {
    let mut s = raw.trim();
    if s.is_empty() {
        return None;
    }
    // Strip common wrappers like Option<T>, Arc<T>, Box<T>, Ref<T>, SharedPtr<T>, unique_ptr<T>
    for wrapper in [
        "Option<",
        "Arc<",
        "Rc<",
        "Box<",
        "Mutex<",
        "RwLock<",
        "Vec<",
        "std::unique_ptr<",
        "std::shared_ptr<",
        "unique_ptr<",
        "shared_ptr<",
        "Promise<",
        "Readonly<",
    ] {
        if let Some(rest) = s.strip_prefix(wrapper) {
            if let Some(inner) = rest.strip_suffix('>') {
                s = inner.trim();
            }
        }
    }
    // Strip pointer/reference/nullable/const qualifiers
    s = s
        .trim_start_matches("const ")
        .trim_start_matches("mut ")
        .trim_start_matches('&')
        .trim_start_matches('*')
        .trim_end_matches(['*', '&', '?', ' ']);
    if let Some(before_gen) = s.split('<').next() {
        s = before_gen.trim();
    }
    if let Some(before_arr) = s.split('[').next() {
        s = before_arr.trim();
    }
    let short = s
        .rsplit("::")
        .next()
        .unwrap_or(s)
        .rsplit('.')
        .next()
        .unwrap_or(s)
        .trim();
    if short.is_empty()
        || short.len() > 80
        || matches!(
            short,
            "var" | "let" | "const" | "auto" | "int" | "float" | "double" | "bool" | "string"
                | "str" | "number" | "boolean" | "any" | "void" | "object" | "u8" | "u16" | "u32"
                | "u64" | "i32" | "i64" | "usize" | "f32" | "f64" | "self" | "Self"
        )
    {
        return None;
    }
    if !short
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
    {
        return None;
    }
    Some(short.to_string())
}

fn node_text<'a>(node: Node<'a>, src: &'a [u8]) -> &'a str {
    node.utf8_text(src).unwrap_or("").trim()
}

fn extract_ctor_type(expr: Node, src: &[u8]) -> Option<String> {
    let text = node_text(expr, src);
    // `new Foo(...)`
    if let Some(rest) = text.strip_prefix("new ") {
        let head = rest.split(['(', '<', '{', ' ']).next().unwrap_or("");
        return clean_type_name(head);
    }
    // `Foo::new(...)` or `Foo::default()`
    if let Some((ty, _)) = text.split_once("::") {
        if ty.chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
            return clean_type_name(ty);
        }
    }
    // Python `Foo(...)`
    if let Some((head, _)) = text.split_once('(') {
        let short = head.rsplit('.').next().unwrap_or(head).trim();
        if short.chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
            return clean_type_name(short);
        }
    }
    None
}

fn record_binding(map: &mut HashMap<String, Vec<(u32, String)>>, var: &str, line: u32, ty: &str) {
    let v = var.trim().trim_start_matches("self.").trim_start_matches("this.");
    if v.is_empty() || v.len() > 64 {
        return;
    }
    if let Some(clean_ty) = clean_type_name(ty) {
        let entry = map.entry(v.to_string()).or_default();
        if entry.len() < 16 {
            entry.push((line, clean_ty));
        }
    }
}

fn walk_bindings(
    node: Node,
    src: &[u8],
    lang: SymbolLang,
    map: &mut HashMap<String, Vec<(u32, String)>>,
    depth: usize,
) {
    if depth > 64 || map.len() > 512 {
        return;
    }
    let line = (node.start_position().row + 1) as u32;
    let kind = node.kind();

    match lang {
        SymbolLang::CSharp => match kind {
            "parameter" => {
                if let (Some(t), Some(n)) = (
                    node.child_by_field_name("type"),
                    node.child_by_field_name("name"),
                ) {
                    record_binding(map, node_text(n, src), line, node_text(t, src));
                }
            }
            "variable_declaration" => {
                let ty_text = node
                    .child_by_field_name("type")
                    .map(|t| node_text(t, src))
                    .unwrap_or("");
                let mut c = node.walk();
                for child in node.named_children(&mut c) {
                    if child.kind() == "variable_declarator" {
                        if let Some(n) = child.child_by_field_name("name").or_else(|| child.named_child(0)) {
                            let var = node_text(n, src);
                            if ty_text == "var" || ty_text.is_empty() {
                                if let Some(init) = child.named_child(1) {
                                    if let Some(inferred) = extract_ctor_type(init, src) {
                                        record_binding(map, var, line, &inferred);
                                    }
                                }
                            } else {
                                record_binding(map, var, line, ty_text);
                            }
                        }
                    }
                }
            }
            _ => {}
        },
        SymbolLang::Cpp => match kind {
            "parameter_declaration" | "declaration" | "field_declaration" => {
                if let (Some(t), Some(d)) = (
                    node.child_by_field_name("type"),
                    node.child_by_field_name("declarator"),
                ) {
                    let decl_text = node_text(d, src);
                    let var = decl_text
                        .trim_start_matches(['*', '&', ' '])
                        .split(['=', '(', '[', ' '])
                        .next()
                        .unwrap_or("");
                    record_binding(map, var, line, node_text(t, src));
                }
            }
            _ => {}
        },
        SymbolLang::TypeScript | SymbolLang::Tsx => match kind {
            "required_parameter" | "optional_parameter" => {
                if let (Some(p), Some(t)) = (
                    node.child_by_field_name("pattern"),
                    node.child_by_field_name("type"),
                ) {
                    let t_clean = node_text(t, src).trim_start_matches(':').trim();
                    record_binding(map, node_text(p, src), line, t_clean);
                }
            }
            "variable_declarator" => {
                if let Some(n) = node.child_by_field_name("name") {
                    let var = node_text(n, src);
                    if let Some(t) = node.child_by_field_name("type") {
                        let t_clean = node_text(t, src).trim_start_matches(':').trim();
                        record_binding(map, var, line, t_clean);
                    } else if let Some(val) = node.child_by_field_name("value") {
                        if let Some(inferred) = extract_ctor_type(val, src) {
                            record_binding(map, var, line, &inferred);
                        }
                    }
                }
            }
            "public_field_definition" => {
                if let (Some(n), Some(t)) = (
                    node.child_by_field_name("name"),
                    node.child_by_field_name("type"),
                ) {
                    let t_clean = node_text(t, src).trim_start_matches(':').trim();
                    record_binding(map, node_text(n, src), line, t_clean);
                }
            }
            _ => {}
        },
        SymbolLang::Rust => match kind {
            "parameter" => {
                if let (Some(p), Some(t)) = (
                    node.child_by_field_name("pattern"),
                    node.child_by_field_name("type"),
                ) {
                    record_binding(map, node_text(p, src), line, node_text(t, src));
                }
            }
            "let_declaration" => {
                if let Some(p) = node.child_by_field_name("pattern") {
                    let var = node_text(p, src).trim_start_matches("mut ").trim();
                    if let Some(t) = node.child_by_field_name("type") {
                        record_binding(map, var, line, node_text(t, src));
                    } else if let Some(val) = node.child_by_field_name("value") {
                        if let Some(inferred) = extract_ctor_type(val, src) {
                            record_binding(map, var, line, &inferred);
                        }
                    }
                }
            }
            "field_declaration" => {
                if let (Some(n), Some(t)) = (
                    node.child_by_field_name("name"),
                    node.child_by_field_name("type"),
                ) {
                    record_binding(map, node_text(n, src), line, node_text(t, src));
                }
            }
            _ => {}
        },
        SymbolLang::Python => match kind {
            "typed_parameter" | "typed_default_parameter" => {
                if let (Some(n), Some(t)) = (
                    node.named_child(0),
                    node.child_by_field_name("type"),
                ) {
                    record_binding(map, node_text(n, src), line, node_text(t, src));
                }
            }
            "assignment" => {
                if let Some(left) = node.child_by_field_name("left") {
                    let var = node_text(left, src);
                    if let Some(t) = node.child_by_field_name("type") {
                        record_binding(map, var, line, node_text(t, src));
                    } else if let Some(right) = node.child_by_field_name("right") {
                        if let Some(inferred) = extract_ctor_type(right, src) {
                            record_binding(map, var, line, &inferred);
                        }
                    }
                }
            }
            _ => {}
        },
    }

    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        walk_bindings(child, src, lang, map, depth + 1);
    }
}

/// On-demand single-file local receiver type inference (16-file mtime LRU, 0 persistent RAM).
/// Example: `player.TakeDamage()` -> resolves `"player"` to `"Player"`.
pub fn infer_receiver_type_blocking(
    abs_path: &Path,
    rel_path: &str,
    line: u32,
    receiver_name: &str,
) -> Option<String> {
    let receiver = receiver_name.trim();
    if receiver.is_empty() {
        return None;
    }
    let lang = detect_symbol_lang(rel_path)?;
    let abs_str = abs_path.to_string_lossy().to_string();
    let meta = std::fs::metadata(abs_path).ok()?;
    if !meta.is_file() || meta.len() > MAX_INDEXABLE_FILE_BYTES * 4 {
        return None;
    }
    let mtime_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);

    // 1. Check 16-file true LRU cache (move hit to back)
    {
        if let Ok(mut guard) = cache_mutex().lock() {
            if let Some(pos) = guard
                .iter()
                .position(|e| e.abs_path == abs_str && e.mtime_secs == mtime_secs)
            {
                let entry = guard.remove(pos);
                let hit = pick_closest_type(&entry.bindings, receiver, line);
                guard.push(entry);
                return hit;
            }
        }
    }

    // 2. Parse single file on demand
    let bytes = std::fs::read(abs_path).ok()?;
    let mut parser = ReusableSymbolParser::new();
    let tree = parser.parse_tree(lang, &bytes)?;
    let mut bindings = HashMap::new();
    walk_bindings(tree.root_node(), &bytes, lang, &mut bindings, 0);
    let result = pick_closest_type(&bindings, receiver, line);

    if let Ok(mut guard) = cache_mutex().lock() {
        guard.retain(|e| e.abs_path != abs_str);
        if guard.len() >= MAX_TYPE_INFER_CACHE_FILES {
            guard.remove(0);
        }
        guard.push(CachedFileBindings {
            abs_path: abs_str,
            mtime_secs,
            bindings,
        });
    }
    result
}

/// Clear the 16-file local receiver type inference cache (called on cache clear / ADE idle eviction).
pub fn clear_type_infer_cache() {
    if let Ok(mut guard) = cache_mutex().lock() {
        guard.clear();
    }
}

fn pick_closest_type(
    bindings: &HashMap<String, Vec<(u32, String)>>,
    receiver: &str,
    line: u32,
) -> Option<String> {
    let list = bindings.get(receiver)?;
    // Prefer closest binding at or before `line`, else earliest class field binding
    list.iter()
        .filter(|(ln, _)| *ln <= line)
        .max_by_key(|(ln, _)| *ln)
        .or_else(|| list.first())
        .map(|(_, ty)| ty.clone())
}
