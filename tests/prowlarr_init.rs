//! `prowlarr-init` runs again whenever the torrent stack is recreated. It seeds
//! each default indexer once, and must not undo what someone later turned off or
//! removed from the dashboard's Indexers page. These tests run the real script
//! against a stand-in `curl` that keeps Prowlarr's indexers in a text file.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Indexers are `id|name|enabled` lines. Prowlarr's lists are pretty-printed and
/// the script depends on that indentation, so reproduce it exactly.
const FAKE_CURL: &str = r#"#!/bin/sh
method=GET
body=
url=
while [ $# -gt 0 ]; do
    case "$1" in
        -X) method=$2; shift ;;
        -H|--data-urlencode) shift ;;
        --data|--data-binary) body=$2; shift ;;
        http*) url=$1 ;;
    esac
    shift
done
case "$body" in @*) body=$(cat "${body#@}") ;; esac
body=$(printf '%s' "$body" | tr '\n' ' ')
state=$FAKE_STATE/indexers

case "$method $url" in
    "GET "*/api/v1/indexer)
        echo "["
        while IFS='|' read -r id name enabled; do
            printf '  {\n    "name": "%s",\n    "enable": %s,\n    "id": %s\n  },\n' \
                "$name" "$enabled" "$id"
        done <"$state"
        echo "]"
        ;;
    "POST "*/api/v1/indexer)
        name=$(printf '%s' "$body" | sed 's/.*"enable": false,  *"name": "\([^"]*\)".*/\1/')
        if grep -Fqx "$name" "$FAKE_STATE/broken"; then exit 22; fi
        id=$(cat "$FAKE_STATE/next-id")
        echo $((id + 1)) >"$FAKE_STATE/next-id"
        echo "$id|$name|false" >>"$state"
        ;;
    "PUT "*/api/v1/indexer/bulk)
        echo "$body" >>"$FAKE_STATE/bulk"
        id=$(printf '%s' "$body" | sed 's/.*"ids": \[\([0-9]*\)\].*/\1/')
        case "$body" in
            *'"enable": true'*) sed -i "s/^\($id|.*\)|false\$/\1|true/" "$state" ;;
        esac
        ;;
    "GET "*/api/v1/tag)
        printf '[\n  {\n    "label": "flaresolverr",\n    "id": 9\n  }\n]\n'
        ;;
    "GET "*/torrents/categories) echo '{"prowlarr":{},"tv":{},"movies":{}}' ;;
    *) echo "[]" ;;
esac
"#;

struct Stack {
    root: PathBuf,
}

impl Stack {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "churn-prowlarr-init-{}-{label}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        for dir in ["bin", "prowlarr", "qbittorrent/qBittorrent"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        fs::write(root.join("bin/curl"), FAKE_CURL).unwrap();
        fs::set_permissions(root.join("bin/curl"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(
            root.join("prowlarr/config.xml"),
            "<Config>\n  <ApiKey>key</ApiKey>\n</Config>\n",
        )
        .unwrap();
        fs::write(
            root.join("qbittorrent/qBittorrent/qBittorrent.conf"),
            "[WebUI]\nAPIKey=qbt\n",
        )
        .unwrap();
        fs::write(root.join("indexers"), "").unwrap();
        fs::write(root.join("broken"), "").unwrap();
        fs::write(root.join("next-id"), "1\n").unwrap();
        Stack { root }
    }

    /// Run `prowlarr-init` and return the bulk edits it sent.
    fn run(&self, keys: &str) -> String {
        let _ = fs::remove_file(self.root.join("bulk"));
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("torrent/scripts/prowlarr-init.sh");
        let path = format!(
            "{}:{}",
            self.root.join("bin").display(),
            std::env::var("PATH").unwrap()
        );
        let output = Command::new("sh")
            .arg(script)
            .env("PATH", path)
            .env("FAKE_STATE", &self.root)
            .env("PROWLARR_CONFIG_ROOT", self.root.join("prowlarr"))
            .env("QBITTORRENT_CONFIG_ROOT", self.root.join("qbittorrent"))
            .env("PROWLARR_INDEXERS", keys)
            .env("INIT_TIMEOUT_SECONDS", "5")
            // Without it the script stops before the Sonarr and Radarr wiring.
            .env_remove("HOST_IP")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "prowlarr-init failed:\n{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        fs::read_to_string(self.root.join("bulk")).unwrap_or_default()
    }

    fn indexers(&self) -> String {
        fs::read_to_string(self.root.join("indexers")).unwrap()
    }

    fn set_indexers(&self, indexers: &str) {
        fs::write(self.root.join("indexers"), indexers).unwrap();
    }
}

impl Drop for Stack {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn a_first_run_adds_and_enables_every_default() {
    let stack = Stack::new("first");
    let bulk = stack.run("eztv,thepiratebay");
    assert_eq!(stack.indexers(), "1|EZTV|true\n2|The Pirate Bay|true\n");
    assert_eq!(bulk.matches("\"tags\": [9]").count(), 2, "{bulk}");
}

#[test]
fn a_later_run_keeps_indexers_off_or_removed() {
    let stack = Stack::new("later");
    stack.run("eztv,yts,thepiratebay");
    // YTS was removed and EZTV turned off.
    stack.set_indexers("1|EZTV|false\n3|The Pirate Bay|true\n");
    let bulk = stack.run("eztv,yts,thepiratebay");
    assert_eq!(stack.indexers(), "1|EZTV|false\n3|The Pirate Bay|true\n");
    assert!(!bulk.contains("enable"), "{bulk}");
    assert_eq!(bulk.matches("\"tags\": [9]").count(), 2, "{bulk}");
}

#[test]
fn an_indexer_that_could_not_be_added_is_tried_again() {
    let stack = Stack::new("retry");
    fs::write(stack.root.join("broken"), "YTS\n").unwrap();
    stack.run("eztv,yts");
    assert_eq!(stack.indexers(), "1|EZTV|true\n");
    fs::write(stack.root.join("broken"), "").unwrap();
    stack.run("eztv,yts");
    assert_eq!(stack.indexers(), "1|EZTV|true\n2|YTS|true\n");
}

#[test]
fn a_key_added_later_is_still_seeded() {
    let stack = Stack::new("new-key");
    // The key of one indexer is a prefix of the other's.
    stack.run("torrentdownloads");
    stack.run("torrentdownloads,torrentdownload");
    assert_eq!(
        stack.indexers(),
        "1|Torrent Downloads|true\n2|TorrentDownload|true\n"
    );
}

#[test]
fn an_install_from_before_seeding_was_recorded_is_seeded_once_more() {
    let stack = Stack::new("upgrade");
    stack.set_indexers("7|EZTV|false\n");
    stack.run("eztv");
    assert_eq!(stack.indexers(), "7|EZTV|true\n");
    stack.set_indexers("7|EZTV|false\n");
    stack.run("eztv");
    assert_eq!(stack.indexers(), "7|EZTV|false\n");
}
