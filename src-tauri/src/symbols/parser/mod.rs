mod cpp;
mod csharp;
mod python;
mod rust;
mod typescript;

use tree_sitter::{Node, Parser, Tree};

use crate::symbols::types::{OutlineSymbol, ParsedFile, RawSymbol, SymbolKind};

pub const MAX_INDEXABLE_FILE_BYTES: u64 = 512 * 1024; // 512 KB cap
pub(crate) const MAX_AST_DEPTH: usize = 96;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SymbolLang {
    CSharp,
    Cpp,
    TypeScript,
    Tsx,
    Rust,
    Python,
}

/// Detect whether a relative path is eligible for symbol indexing (0-alloc filename slice).
/// Skips generated/minified artifacts so 20k+ repos stay lean and accurate.
pub fn detect_symbol_lang(rel_path: &str) -> Option<SymbolLang> {
    let raw_name = rel_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(rel_path);
    let file_name = raw_name.to_ascii_lowercase();

    // Skip auto-generated / bundled artifacts
    if file_name.ends_with(".g.cs")
        || file_name.ends_with(".g.i.cs")
        || file_name.ends_with(".designer.cs")
        || file_name.ends_with(".pb.h")
        || file_name.ends_with(".pb.cc")
        || file_name.ends_with(".pb.cpp")
        || file_name.ends_with(".generated.h")
        || file_name.ends_with(".generated.cpp")
        || file_name.ends_with(".min.js")
        || file_name.ends_with(".bundle.js")
        || file_name.ends_with("_pb2.py")
        || file_name.ends_with("_pb2.pyi")
    {
        return None;
    }

    let ext = file_name.rsplit('.').next()?;
    match ext {
        "cs" => Some(SymbolLang::CSharp),
        "c" | "h" | "cc" | "cpp" | "cxx" | "hpp" | "hh" | "hxx" | "inl" => Some(SymbolLang::Cpp),
        "ts" | "mts" | "cts" | "js" | "mjs" | "cjs" => Some(SymbolLang::TypeScript),
        "tsx" | "jsx" => Some(SymbolLang::Tsx),
        "rs" => Some(SymbolLang::Rust),
        "py" | "pyi" => Some(SymbolLang::Python),
        _ => None,
    }
}

/// Reusable per-thread parser pool to avoid re-initializing tree-sitter parsers 20,000 times.
pub struct ReusableSymbolParser {
    parser: Parser,
    current_lang: Option<SymbolLang>,
}

impl Default for ReusableSymbolParser {
    fn default() -> Self {
        Self::new()
    }
}

impl ReusableSymbolParser {
    pub fn new() -> Self {
        Self {
            parser: Parser::new(),
            current_lang: None,
        }
    }

    fn ensure_lang(&mut self, lang: SymbolLang) -> Result<(), String> {
        if self.current_lang == Some(lang) {
            return Ok(());
        }
        let ts_lang = match lang {
            SymbolLang::CSharp => tree_sitter_c_sharp::LANGUAGE.into(),
            SymbolLang::Cpp => tree_sitter_cpp::LANGUAGE.into(),
            SymbolLang::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            SymbolLang::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            SymbolLang::Rust => tree_sitter_rust::LANGUAGE.into(),
            SymbolLang::Python => tree_sitter_python::LANGUAGE.into(),
        };
        self.parser
            .set_language(&ts_lang)
            .map_err(|e| format!("Failed to set tree-sitter language: {}", e))?;
        self.current_lang = Some(lang);
        Ok(())
    }

    /// Parse raw tree-sitter AST for on-demand analysis (references, call hierarchy, local type inference).
    pub fn parse_tree(&mut self, lang: SymbolLang, source: &[u8]) -> Option<Tree> {
        if source.is_empty() || source.len() as u64 > MAX_INDEXABLE_FILE_BYTES * 4 {
            return None;
        }
        if self.ensure_lang(lang).is_err() {
            return None;
        }
        self.parser.parse(source, None)
    }

    pub fn parse(&mut self, lang: SymbolLang, source: &[u8]) -> ParsedFile {
        if source.is_empty() || source.len() as u64 > MAX_INDEXABLE_FILE_BYTES {
            return ParsedFile::default();
        }
        if self.ensure_lang(lang).is_err() {
            return ParsedFile::default();
        }
        let Some(tree) = self.parser.parse(source, None) else {
            return ParsedFile::default();
        };

        let mut out = ParsedFile::default();
        let mut scope_stack: Vec<String> = Vec::with_capacity(8);
        let root = tree.root_node();

        match lang {
            SymbolLang::CSharp => csharp::walk_csharp(root, source, &mut scope_stack, &mut out, 0),
            SymbolLang::Cpp => cpp::walk_cpp(root, source, &mut scope_stack, &mut out, 0),
            SymbolLang::TypeScript | SymbolLang::Tsx => {
                typescript::walk_typescript(root, source, &mut scope_stack, &mut out, 0)
            }
            SymbolLang::Rust => rust::walk_rust(root, source, &mut scope_stack, &mut out, 0),
            SymbolLang::Python => python::walk_python(root, source, &mut scope_stack, &mut out, 0),
        }

        out
    }
}

pub fn parse_file_outline(rel_path: &str, source: &[u8]) -> Vec<OutlineSymbol> {
    let Some(lang) = detect_symbol_lang(rel_path) else {
        return Vec::new();
    };
    let mut parser = ReusableSymbolParser::new();
    let parsed = parser.parse(lang, source);
    parsed
        .symbols
        .into_iter()
        .map(|s| OutlineSymbol {
            name: s.name,
            scope: s.scope,
            kind: s.kind,
            line: s.line,
            end_line: s.end_line,
            col: s.col,
            is_definition: s.is_definition,
        })
        .collect()
}

pub(crate) fn node_text<'a>(node: Node<'a>, src: &'a [u8]) -> &'a str {
    node.utf8_text(src).unwrap_or("").trim()
}

pub(crate) fn current_scope(stack: &[String]) -> String {
    if stack.is_empty() {
        String::new()
    } else {
        stack.last().cloned().unwrap_or_default()
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn push_symbol(
    out: &mut ParsedFile,
    name: &str,
    scope: String,
    name_node: Node,
    decl_node: Node,
    kind: SymbolKind,
    is_definition: bool,
    is_partial: bool,
) {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 160 {
        return;
    }
    let pos = name_node.start_position();
    let start_line = (pos.row + 1) as u32;
    let end_line = ((decl_node.end_position().row + 1) as u32).max(start_line);
    out.symbols.push(RawSymbol {
        name: trimmed.to_string(),
        scope,
        line: start_line,
        end_line,
        col: pos.column.min(u16::MAX as usize) as u16,
        kind,
        is_definition,
        is_partial,
    });
}

pub(crate) fn has_child_text(node: Node, src: &[u8], expected: &str) -> bool {
    let expected_len = expected.len();
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if child.byte_range().len() != expected_len {
            continue;
        }
        if node_text(child, src) == expected {
            return true;
        }
    }
    false
}

pub(crate) fn find_name_node<'a>(node: Node<'a>) -> Option<Node<'a>> {
    if let Some(n) = node.child_by_field_name("name") {
        return Some(n);
    }
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if matches!(
            child.kind(),
            "identifier" | "qualified_name" | "generic_name" | "type_identifier"
        ) {
            return Some(child);
        }
    }
    None
}

pub(crate) fn first_identifier_text<'a>(node: Node<'a>, src: &'a [u8]) -> Option<&'a str> {
    if matches!(
        node.kind(),
        "identifier" | "type_identifier" | "property_identifier" | "field_identifier"
    ) {
        return Some(node_text(node, src));
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if matches!(
            child.kind(),
            "identifier" | "type_identifier" | "property_identifier" | "field_identifier"
        ) {
            return Some(node_text(child, src));
        }
    }
    None
}

pub(crate) fn push_import(out: &mut ParsedFile, raw: &str) {
    let cleaned = raw.trim().trim_matches(['"', '\'', '<', '>']);
    if !cleaned.is_empty() && out.imports.len() < 128 {
        out.imports.push(cleaned.to_string());
    }
}
