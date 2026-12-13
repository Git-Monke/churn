//! Every API path churn-cli calls must exist in `server/openapi.json`, so a
//! renamed or removed route fails CI instead of failing an agent at runtime.

use std::path::{Path, PathBuf};

fn normalize(path: &str) -> String {
    path.split('/')
        .map(|segment| {
            if segment.starts_with('{') && segment.ends_with('}') {
                "{}"
            } else {
                segment
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// A spec parameter (`{}`) matches any segment, including a literal the CLI
/// fills in itself (e.g. `sonarr` for `{source}`).
fn matches(spec: &str, used: &str) -> bool {
    let spec: Vec<&str> = spec.split('/').collect();
    let used: Vec<&str> = used.split('/').collect();
    spec.len() == used.len() && spec.iter().zip(&used).all(|(s, u)| s == u || *s == "{}")
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

fn openapi_paths() -> Vec<String> {
    let spec = Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/openapi.json");
    let spec: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(spec).unwrap()).unwrap();
    let prefix = spec["servers"][0]["url"].as_str().unwrap_or("").to_string();
    spec["paths"]
        .as_object()
        .unwrap()
        .keys()
        .map(|p| normalize(&format!("{prefix}{p}")))
        .collect()
}

fn cli_paths() -> Vec<String> {
    let mut files = Vec::new();
    rust_files(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let mut paths = Vec::new();
    for file in files {
        let text = std::fs::read_to_string(&file).unwrap();
        for (at, _) in text.match_indices("\"/api/") {
            let rest = &text[at + 1..];
            let end = rest.find('"').unwrap();
            let literal = &rest[..end];
            // `format!` arguments like `{id}` or `{}` are path parameters.
            paths.push(normalize(literal));
        }
    }
    paths.sort();
    paths.dedup();
    paths
}

#[test]
fn every_path_the_cli_calls_is_in_the_openapi_spec() {
    let spec = openapi_paths();
    let used = cli_paths();
    assert!(
        used.len() > 20,
        "found only {} paths; is the scan broken?",
        used.len()
    );
    let known = |path: &String| spec.iter().any(|s| matches(s, path));
    let mut missing: Vec<&String> = used.iter().filter(|p| !known(p)).collect();
    // Release refresh paths are built as `{base}/refresh`.
    let refresh = [
        "/api/library/movies/{}/releases/refresh".to_string(),
        "/api/library/shows/{}/{}/releases/refresh".to_string(),
    ];
    missing.extend(refresh.iter().filter(|p| !known(p)));
    assert!(
        missing.is_empty(),
        "not in server/openapi.json: {missing:#?}"
    );
}

#[test]
fn releases_carry_the_fields_the_cli_filters_on() {
    let spec = Path::new(env!("CARGO_MANIFEST_DIR")).join("../server/openapi.json");
    let spec: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(spec).unwrap()).unwrap();
    let release = &spec["components"]["schemas"]["ShowRelease"];
    let required: Vec<&str> = release["required"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    for field in ["id", "title", "sizeBytes", "source", "cam", "canGrab"] {
        assert!(
            required.contains(&field),
            "ShowRelease.{field} is not required"
        );
    }
    for field in ["seeders", "tier", "playback"] {
        assert!(
            release["properties"].get(field).is_some(),
            "ShowRelease.{field} is missing"
        );
    }
    let sources: Vec<&str> = release["properties"]["source"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    for source in [
        "cam", "telesync", "bluray", "webdl", "webrip", "remux", "unknown",
    ] {
        assert!(sources.contains(&source), "source enum lacks {source}");
    }
}
