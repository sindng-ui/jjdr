pub mod analysis;
pub mod analysis_calls;
pub mod cache;
pub mod indexer;
pub mod interner;
pub mod parser;
pub mod ranking;
pub mod store;
pub mod type_infer;
pub mod types;
pub mod workspace_symbols;

#[cfg(test)]
mod tests;

pub use store::SymbolIndexStore;
pub use types::{
    CallHierarchyItem, CallHierarchyResult, IncludeResolveResult, OutlineSymbol, SymbolCacheStats,
    SymbolHoverInfo, SymbolIndexProgress, SymbolIndexStatus, SymbolKind, SymbolMatch,
    SymbolReferenceMatch, SymbolReferenceResult, WorkspaceSymbolMatch,
};
