fn read_package_json_version() -> Option<String> {
    let raw = std::fs::read_to_string("../package.json").ok()?;
    for line in raw.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("\"version\"") {
            let rest = rest.trim_start().strip_prefix(':')?.trim();
            let val = rest.trim_end_matches(',').trim().trim_matches('"').trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn main() {
    println!("cargo:rerun-if-changed=../package.json");
    let app_version =
        read_package_json_version().unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
    println!("cargo:rustc-env=JJDR_APP_VERSION={}", app_version);
    tauri_build::build()
}
