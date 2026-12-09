use tree_sitter::Node;

use crate::symbols::parser::{
    current_scope, first_identifier_text, node_text, push_import, push_symbol, MAX_AST_DEPTH,
};
use crate::symbols::types::{ParsedFile, SymbolKind};

pub(crate) fn walk_rust(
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
        "use_declaration" => {
            if let Some(arg) = node.child_by_field_name("argument") {
                push_import(out, node_text(arg, src));
            }
            return;
        }
        "struct_item" | "enum_item" | "trait_item" | "type_item" | "mod_item" | "const_item"
        | "macro_definition" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let name = node_text(name_node, src);
                let sym_kind = match kind {
                    "struct_item" => SymbolKind::Struct,
                    "enum_item" => SymbolKind::Enum,
                    "trait_item" => SymbolKind::Trait,
                    "type_item" => SymbolKind::TypeAlias,
                    "mod_item" => SymbolKind::Module,
                    "const_item" => SymbolKind::Constant,
                    _ => SymbolKind::Macro,
                };
                if kind == "mod_item" && node.child_by_field_name("body").is_none() {
                    push_import(out, &format!("mod::{}", name));
                }
                push_symbol(
                    out,
                    name,
                    current_scope(scope),
                    name_node,
                    node,
                    sym_kind,
                    true,
                    false,
                );
                if matches!(kind, "mod_item" | "trait_item" | "struct_item" | "enum_item")
                    && !name.is_empty()
                {
                    scope.push(name.to_string());
                    pushed_scope = true;
                } else {
                    return;
                }
            }
        }
        "field_declaration" => {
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
        "enum_variant" => {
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
        "impl_item" => {
            let trait_name = node
                .child_by_field_name("trait")
                .and_then(|t| first_identifier_text(t, src))
                .map(|s| s.to_string());
            if let Some(ty_node) = node.child_by_field_name("type") {
                if let Some(ty_name) = first_identifier_text(ty_node, src) {
                    if let Some(tr) = trait_name {
                        out.bases.push((ty_name.to_string(), vec![tr]));
                    }
                    scope.push(ty_name.to_string());
                    pushed_scope = true;
                }
            }
        }
        "function_item" | "function_signature_item" => {
            if let Some(name_node) = node.child_by_field_name("name") {
                let sc = current_scope(scope);
                let sym_kind = if sc.is_empty() {
                    SymbolKind::Function
                } else {
                    SymbolKind::Method
                };
                push_symbol(
                    out,
                    node_text(name_node, src),
                    sc,
                    name_node,
                    node,
                    sym_kind,
                    kind == "function_item",
                    false,
                );
            }
            return;
        }
        _ => {}
    }

    let mut cursor = node.walk();
    for child in node.named_children(&mut cursor) {
        walk_rust(child, src, scope, out, depth + 1);
    }

    if pushed_scope {
        scope.pop();
    }
}
