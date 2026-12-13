//! The one file churn-cli keeps: which server to talk to and the session cookie.
//!
//! It holds a live session, so it is written owner-only (0600, directory 0700)
//! through a temp file and a rename, the same way the installer writes `.env`.

use std::fs;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct Config {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    /// The last username that signed in; kept after a session expires so the
    /// "log in again" hint can name it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<Session>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// Value of the `churn_session` cookie.
    pub cookie: String,
    pub user_id: String,
    pub name: String,
    pub is_admin: bool,
    /// `admin`, `direct` or `profile`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
}

/// `$CHURN_CLI_CONFIG`, else the platform's per-user config directory.
pub fn default_path() -> Result<PathBuf, String> {
    if let Some(path) = std::env::var_os("CHURN_CLI_CONFIG").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(path));
    }
    let home = std::env::var_os("HOME").filter(|v| !v.is_empty());
    let base = if cfg!(target_os = "macos") {
        home.map(|h| PathBuf::from(h).join("Library/Application Support"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| home.map(|h| PathBuf::from(h).join(".config")))
    };
    base.map(|dir| dir.join("churn-cli").join("config.json"))
        .ok_or_else(|| "cannot find a config directory: set HOME or CHURN_CLI_CONFIG".to_string())
}

pub fn load(path: &Path) -> Result<Config, String> {
    match fs::read_to_string(path) {
        Ok(text) if text.trim().is_empty() => Ok(Config::default()),
        Ok(text) => serde_json::from_str(&text)
            .map_err(|e| format!("{} is not valid churn-cli config: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(format!("cannot read {}: {e}", path.display())),
    }
}

pub fn save(path: &Path, config: &Config) -> Result<(), String> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    if !dir.exists() {
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    }
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())? + "\n";
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "config.json".into());
    let tmp = dir.join(format!(".{file_name}.{}.tmp", std::process::id()));
    let write = || -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        // `mode` is masked by umask only on creation; force it in case the
        // temp file already existed.
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("cannot write {}: {e}", path.display())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("churn-cli-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn a_missing_file_is_an_empty_config() {
        let dir = temp_dir("missing");
        assert_eq!(load(&dir.join("config.json")).unwrap(), Config::default());
    }

    #[test]
    fn saves_owner_only_and_round_trips() {
        let dir = temp_dir("save");
        let path = dir.join("nested").join("config.json");
        let config = Config {
            server: Some("http://media:8080".into()),
            username: Some("jacob".into()),
            session: Some(Session {
                cookie: "abc".into(),
                user_id: "u1".into(),
                name: "jacob".into(),
                is_admin: false,
                kind: "direct".into(),
                profile_id: None,
            }),
        };
        save(&path, &config).unwrap();
        assert_eq!(load(&path).unwrap(), config);
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let dir_mode = fs::metadata(path.parent().unwrap())
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        let _ = fs::remove_dir_all(&dir);
    }
}
