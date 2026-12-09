use tree_sitter::Node;

use crate::symbols::parser::{
    current_scope, node_text, push_import, push_symbol, MAX_AST_DEPTH,
};
use crate::symbols::types::{ParsedFile, SymbolKind};

fn extract_ts_heritage(node: Node, src: &[u8]) -> Vec<String> {
    let mut bases = Vec::new();
    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        if child.kind() == "class_heritage" {
            let mut c2 = child.walk();
            for clause in child.named_children(&mut c2) {
                let mut c3 = clause.walk();
                for item in clause.named_children(&mut c3) {
                    let raw = node_text(item, src);
                    let clean = raw
                        .split('<')
                        .next()
                        .unwrap_or(raw)
                        .rsplit('.')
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

pub(crate) fn walk_typescript(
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
        "import_statement" | "export_statement" => {
            if let Some(source_node) = node.child_by_field_name("source") {
                push_import(out, node_text(source_node, src));
            }
            if kind == "import_statement" {
                return;
            }
        }
        "class_declaration" | "abstract_class_declaration" => {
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
                    let bases = extract_ts_heritage(node, src);
                    if !bases.is_empty() {
                        out.bases.push((name.to_string(), bases));
                    }
                    scope.push(name.to_string());
                    pushed_scope = true;
                }
            }
        }
        "interface_declaration" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, src);
                push_symbol(
                    out,
                    name,
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Interface,
                    true,
                    false,
                );
                if !name.is_empty() {
                    scope.push(name.to_string());
                    pushed_scope = true;
                }
            }
        }
        "type_alias_declaration" => {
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
        "enum_declaration" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, src);
                push_symbol(
                    out,
                    name,
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Enum,
                    true,
                    false,
                );
                if !name.is_empty() {
                    scope.push(name.to_string());
                    pushed_scope = true;
                }
            }
        }
        "enum_assignment" => {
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
        "public_field_definition" | "property_signature" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Field,
                    true,
                    false,
                );
            }
            return;
        }
        "function_declaration" | "generator_function_declaration" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                push_symbol(
                    out,
                    node_text(name_node, src),
                    current_scope(scope),
                    name_node,
                    node,
                    SymbolKind::Function,
                    true,
                    false,
                );
            }
            return;
        }
        "method_definition" | "method_signature" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, src);
                let sym_kind = if name == "constructor" {
                    SymbolKind::Constructor
                } else {
                    SymbolKind::Method
                };
                push_symbol(
                    out,
                    name,
                    current_scope(scope),
                    name_node,
                    node,
                    sym_kind,
                    kind == "method_definition",
                    false,
                );
            }
            return;
        }
        "variable_declarator" => {
            if let (Some(name_node), Some(val_node)) = (
                node.child_by_field_name("name"),
                node.child_by_field_name("value"),
            ) {
                if name_node.kind() == "identifier" {
                    let vk = val_node.kind();
                    let is_react_memo = vk == "call_expression"
                        && val_node
                            .child_by_field_name("function")
                            .is_some_and(|fn_node| {
                                matches!(
                                    node_text(fn_node, src),
                                    "React.memo" | "memo" | "React.forwardRef" | "forwardRef"
                                )
                            });
                    if matches!(vk, "arrow_function" | "function_expression") || is_react_memo {
                        push_symbol(
                            out,
                            node_text(name_node, src),
                            current_scope(scope),
                            name_node,
                            node,
                            SymbolKind::Function,
                            true,
                            false,
                        );
                        return;
                    } else if scope.is_empty() && depth <= 3 {
                        let name = node_text(name_node, src);
                        if name.len() >= 2
                            && name
                                .chars()
                                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
                        {
                            push_symbol(
                                out,
                                name,
                                current_scope(scope),
                                name_node,
                                node,
                                SymbolKind::Constant,
                                true,
                                false,
                            );
                            return;
                        }
                    }
                    // Do not recurse into call_expression arguments (prevents local closures polluting global index)
                    if vk == "call_expression" {
                        return;
                    }
                }
            }
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        walk_typescript(child, src, scope, out, depth + 1);
    }

    if pushed_scope {
        scope.pop();
    }
}
