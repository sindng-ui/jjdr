use tree_sitter::Node;

use crate::symbols::parser::{
    current_scope, find_name_node, has_child_text, node_text, push_symbol, MAX_AST_DEPTH,
};
use crate::symbols::types::{ParsedFile, SymbolKind};

fn extract_csharp_bases(node: Node, src: &[u8]) -> Vec<String> {
    let mut bases = Vec::new();
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if child.kind() == "base_list" {
            let mut c2 = child.walk();
            for item in child.named_children(&mut c2) {
                let raw = node_text(item, src);
                let base_clean = raw
                    .split('<')
                    .next()
                    .unwrap_or(raw)
                    .rsplit('.')
                    .next()
                    .unwrap_or(raw)
                    .trim();
                if !base_clean.is_empty() && base_clean.len() <= 80 {
                    bases.push(base_clean.to_string());
                }
            }
        }
    }
    bases
}

pub(crate) fn walk_csharp(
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
        "using_directive" => {
            if let Some(name_node) = node.child_by_field_name("name").or_else(|| node.named_child(0))
            {
                let text = node_text(name_node, src);
                if !text.is_empty() && out.usings.len() < 128 {
                    out.usings.push(text.to_string());
                }
            }
            return;
        }
        "namespace_declaration" | "file_scoped_namespace_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                let ns = node_text(name_node, src);
                if !ns.is_empty() {
                    let short = ns.rsplit('.').next().unwrap_or(ns);
                    push_symbol(
                        out,
                        short,
                        current_scope(scope),
                        name_node,
                        node,
                        SymbolKind::Namespace,
                        true,
                        false,
                    );
                    scope.push(short.to_string());
                    pushed_scope = true;
                }
            }
        }
        "class_declaration"
        | "struct_declaration"
        | "interface_declaration"
        | "record_declaration"
        | "enum_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                let name = node_text(name_node, src);
                let sym_kind = match kind {
                    "class_declaration" => SymbolKind::Class,
                    "struct_declaration" => SymbolKind::Struct,
                    "interface_declaration" => SymbolKind::Interface,
                    "record_declaration" => SymbolKind::Record,
                    _ => SymbolKind::Enum,
                };
                let is_partial = has_child_text(node, src, "partial");
                push_symbol(
                    out,
                    name,
                    current_scope(scope),
                    name_node,
                    node,
                    sym_kind,
                    true,
                    is_partial,
                );
                if !name.is_empty() {
                    let bases = extract_csharp_bases(node, src);
                    if !bases.is_empty() {
                        out.bases.push((name.to_string(), bases));
                    }
                    scope.push(name.to_string());
                    pushed_scope = true;
                }
            }
        }
        "enum_member_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::EnumMember,
                    true,
                    false,
                );
            }
            return;
        }
        "field_declaration" => {
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                if child.kind() == "variable_declaration" {
                    let mut c2 = child.walk();
                    for v in child.named_children(&mut c2) {
                        if v.kind() == "variable_declarator" {
                            if let Some(id) =
                                v.child_by_field_name("name").or_else(|| v.named_child(0))
                            {
                                let is_const = has_child_text(node, src, "const");
                                push_symbol(
                                    out,
                                    node_text(id, src),
                                    current_scope(scope),
                                    id,
                                    node,
                                    if is_const {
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
            }
            return;
        }
        "method_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                let has_body = node.child_by_field_name("body").is_some();
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Method,
                    has_body,
                    false,
                );
            }
            return; // skip method body internals for speed and memory
        }
        "constructor_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Constructor,
                    true,
                    false,
                );
            }
            return;
        }
        "property_declaration" | "indexer_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Property,
                    true,
                    false,
                );
            }
            return;
        }
        "delegate_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Delegate,
                    true,
                    false,
                );
            }
            return;
        }
        "event_declaration" => {
            if let Some(name_node) = find_name_node(node) {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Event,
                    true,
                    false,
                );
            }
            return;
        }
        "event_field_declaration" => {
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                if child.kind() == "variable_declaration" {
                    let mut c2 = child.walk();
                    for v in child.named_children(&mut c2) {
                        if v.kind() == "variable_declarator" {
                            if let Some(id) =
                                v.child_by_field_name("name").or_else(|| v.named_child(0))
                            {
                                push_symbol(
                                    out,
                                    node_text(id, src),
                                    current_scope(scope),
                                    id,
                                    node,
                                    SymbolKind::Event,
                                    true,
                                    false,
                                );
                            }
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
        walk_csharp(child, src, scope, out, depth + 1);
    }

    if pushed_scope && kind != "file_scoped_namespace_declaration" {
        scope.pop();
    }
}
