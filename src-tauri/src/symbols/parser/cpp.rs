use tree_sitter::Node;

use crate::symbols::parser::{current_scope, node_text, push_symbol, MAX_AST_DEPTH};
use crate::symbols::types::{ParsedFile, SymbolKind};

fn extract_cpp_declarator_name<'a>(
    node: Node<'a>,
    src: &'a [u8],
    depth: usize,
) -> Option<(Option<String>, String, Node<'a>)> {
    if depth > 16 {
        return None;
    }
    match node.kind() {
        "identifier" | "field_identifier" | "type_identifier" | "destructor_name" => {
            return Some((None, node_text(node, src).to_string(), node));
        }
        "qualified_identifier" => {
            let scope_text = node.child_by_field_name("scope").map(|s| {
                let raw = node_text(s, src);
                raw.rsplit("::").next().unwrap_or(raw).trim().to_string()
            });
            if let Some(name_node) = node.child_by_field_name("name") {
                if let Some((inner_scope, name, anchor)) =
                    extract_cpp_declarator_name(name_node, src, depth + 1)
                {
                    return Some((inner_scope.or(scope_text), name, anchor));
                }
            }
        }
        "function_declarator"
        | "pointer_declarator"
        | "reference_declarator"
        | "parenthesized_declarator"
        | "attributed_declarator"
        | "array_declarator" => {
            if let Some(decl) = node.child_by_field_name("declarator") {
                return extract_cpp_declarator_name(decl, src, depth + 1);
            }
            let mut cursor = node.walk();
            for child in node.named_children(&mut cursor) {
                if let Some(found) = extract_cpp_declarator_name(child, src, depth + 1) {
                    return Some(found);
                }
            }
        }
        "template_function" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                return extract_cpp_declarator_name(name_node, src, depth + 1);
            }
        }
        _ => {}
    }
    None
}

fn contains_function_declarator(node: Node, depth: usize) -> bool {
    if depth > 8 {
        return false;
    }
    if node.kind() == "function_declarator" {
        return true;
    }
    if let Some(d) = node.child_by_field_name("declarator") {
        return contains_function_declarator(d, depth + 1);
    }
    false
}

fn extract_cpp_bases(node: Node, src: &[u8]) -> Vec<String> {
    let mut bases = Vec::new();
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if child.kind() == "base_class_clause" {
            let mut c2 = child.walk();
            for item in child.named_children(&mut c2) {
                if matches!(
                    item.kind(),
                    "type_identifier" | "qualified_identifier" | "template_type"
                ) {
                    let raw = node_text(item, src);
                    let clean = raw
                        .split('<')
                        .next()
                        .unwrap_or(raw)
                        .rsplit("::")
                        .next()
                        .unwrap_or(raw)
                        .trim();
                    if !clean.is_empty() && clean.len() <= 80 {
                        bases.push(clean.to_string());
                    }
                }
            }
        }
    }
    bases
}

pub(crate) fn walk_cpp(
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
        "preproc_include" => {
            if let Some(path_node) = node.child_by_field_name("path") {
                let raw = node_text(path_node, src);
                let cleaned = raw
                    .trim_start_matches(['"', '<'])
                    .trim_end_matches(['"', '>'])
                    .trim();
                if !cleaned.is_empty() && out.includes.len() < 128 {
                    out.includes.push(cleaned.to_string());
                }
            }
            return;
        }
        "preproc_def" | "preproc_function_def" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Macro,
                    true,
                    false,
                );
            }
            return;
        }
        "namespace_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let ns = node_text(name_node, src);
                let short = ns.rsplit("::").next().unwrap_or(ns);
                if !short.is_empty() {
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
        "class_specifier" | "struct_specifier" | "enum_specifier" | "union_specifier" => {
            let has_body = node.child_by_field_name("body").is_some();
            if let Some(name_node) = node.child_by_field_name("name") {
                let raw = node_text(name_node, src);
                let short = raw.rsplit("::").next().unwrap_or(raw).trim();
                let sym_kind = match kind {
                    "class_specifier" => SymbolKind::Class,
                    "enum_specifier" => SymbolKind::Enum,
                    _ => SymbolKind::Struct,
                };
                if !short.is_empty() {
                    push_symbol(
                        out,
                        short,
                        current_scope(scope),
                        name_node,
                        node,
                        sym_kind,
                        has_body,
                        false,
                    );
                    if has_body {
                        let bases = extract_cpp_bases(node, src);
                        if !bases.is_empty() {
                            out.bases.push((short.to_string(), bases));
                        }
                        scope.push(short.to_string());
                        pushed_scope = true;
                    }
                }
            }
            if !has_body {
                return;
            }
        }
        "enumerator" => {
            if let Some(name_node) = node.child_by_field_name("name") {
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
        "function_definition" => {
            if let Some(decl) = node.child_by_field_name("declarator") {
                if let Some((qual_scope, name, anchor)) = extract_cpp_declarator_name(decl, src, 0)
                {
                    let effective_scope = qual_scope.unwrap_or_else(|| current_scope(scope));
                    let sym_kind = if effective_scope.is_empty() {
                        SymbolKind::Function
                    } else {
                        SymbolKind::Method
                    };
                    push_symbol(
                        out,
                        &name,
                        effective_scope,
                        anchor,
                        node,
                        sym_kind,
                        true,
                        false,
                    );
                }
            }
            return; // skip function body internals
        }
        "declaration" | "field_declaration" => {
            if let Some(decl) = node.child_by_field_name("declarator") {
                if contains_function_declarator(decl, 0) {
                    if let Some((qual_scope, name, anchor)) =
                        extract_cpp_declarator_name(decl, src, 0)
                    {
                        let effective_scope = qual_scope.unwrap_or_else(|| current_scope(scope));
                        let sym_kind = if effective_scope.is_empty() {
                            SymbolKind::Function
                        } else {
                            SymbolKind::Method
                        };
                        push_symbol(
                            out,
                            &name,
                            effective_scope,
                            anchor,
                            node,
                            sym_kind,
                            false,
                            false,
                        );
                    }
                    return;
                } else if kind == "field_declaration" && !scope.is_empty() {
                    if let Some((_, name, anchor)) = extract_cpp_declarator_name(decl, src, 0) {
                        push_symbol(
                            out,
                            &name,
                            current_scope(scope),
                            anchor,
                            node,
                            SymbolKind::Field,
                            true,
                            false,
                        );
                    }
                    return;
                }
            }
        }
        "type_definition" => {
            if let Some(decl) = node.child_by_field_name("declarator") {
                if let Some((_, name, anchor)) = extract_cpp_declarator_name(decl, src, 0) {
                    push_symbol(
                        out,
                        &name,
                        current_scope(scope),
                        anchor,
                        node,
                        SymbolKind::TypeAlias,
                        true,
                        false,
                    );
                }
            }
        }
        "alias_declaration" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::TypeAlias,
                    true,
                    false,
                );
            }
            return;
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        walk_cpp(child, src, scope, out, depth + 1);
    }

    if pushed_scope {
        scope.pop();
    }
}
