use tree_sitter::Node;

use crate::symbols::parser::{
    current_scope, node_text, push_import, push_symbol, MAX_AST_DEPTH,
};
use crate::symbols::types::{ParsedFile, SymbolKind};

fn extract_python_bases(node: Node, src: &[u8]) -> Vec<String> {
    let mut bases = Vec::new();
    if let Some(supers) = node.child_by_field_name("superclasses") {
        let mut cursor = supers.walk();
        for child in supers.named_children(&mut cursor) {
            let raw = node_text(child, src);
            let clean = raw
                .split('[')
                .next()
                .unwrap_or(raw)
                .rsplit('.')
                .next()
                .unwrap_or(raw)
                .trim();
            if !clean.is_empty() && clean.len() <= 80 && clean != "object" {
                bases.push(clean.to_string());
            }
        }
    }
    bases
}

pub(crate) fn walk_python(
    node: Node,
    src: &[u8],
    scope: &mut Vec<String>,
    out: &mut ParsedFile,
    depth: usize,
) {
    if depth >= MAX_AST_DEPTH {
        return;
    }

    let kind = node.kind();
    let mut pushed_scope = false;

    match kind {
        "import_statement" => {
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                match child.kind() {
                    "dotted_name" => push_import(out, node_text(child, src)),
                    "aliased_import" => {
                        if let Some(n) = child.child_by_field_name("name") {
                            push_import(out, node_text(n, src));
                        }
                    }
                    _ => {}
                }
            }
            return;
        }
        "import_from_statement" => {
            if let Some(module_node) = node.child_by_field_name("module_name") {
                push_import(out, node_text(module_node, src));
            }
            return;
        }
        "class_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, src);
                push_symbol(
                    out,
                    name,
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Class,
                    true,
                    false,
                );
                if !name.is_empty() {
                    let bases = extract_python_bases(node, src);
                    if !bases.is_empty() {
                        out.bases.push((name.to_string(), bases));
                    }
                    scope.push(name.to_string());
                    pushed_scope = true;
                }
            }
        }
        "function_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, src);
                let sc = current_scope(scope);
                let sym_kind = if sc.is_empty() {
                    SymbolKind::Function
                } else if name == "__init__" {
                    SymbolKind::Constructor
                } else {
                    SymbolKind::Method
                };
                push_symbol(out, name, sc, name_node, node, sym_kind, true, false);
            }
            return; // skip function body internals for speed and memory
        }
        "assignment" => {
            if depth <= 3 {
                if let Some(left) = node.child_by_field_name("left") {
                    if left.kind() == "identifier" {
                        let name = node_text(left, src);
                        let is_upper = name.len() >= 2
                            && name
                                .chars()
                                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_');
                        if is_upper || !scope.is_empty() {
                            push_symbol(
                                out,
                                name,
                                current_scope(scope),
                                left,
                                node,
                                if is_upper {
                                    SymbolKind::Constant
                                } else {
                                    SymbolKind::Field
                                },
                                true,
                                false,
                            );
                        }
                    }
                }
            }
            return;
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        walk_python(child, src, scope, out, depth + 1);
    }

    if pushed_scope {
        scope.pop();
    }
}
