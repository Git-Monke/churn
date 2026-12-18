//! Render the real `server/docker-compose.yml` with the GPU override churn
//! writes, so the generated YAML is proven to pass through Docker Compose as
//! intended. `docker` is required, like the compose gate: a silently skipped
//! check would let a broken override reach an install.

use std::path::{Path, PathBuf};
use std::process::Command;

use churn::gpu::{self, Acceleration};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fixture_env() -> PathBuf {
    repo_root().join("tests/compose-gpu.env")
}

fn temp_server_dir(label: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("churn-compose-gpu-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::copy(
        repo_root().join("server/docker-compose.yml"),
        dir.join("docker-compose.yml"),
    )
    .unwrap();
    dir
}

fn render(server_dir: &Path) -> serde_json::Value {
    let output = Command::new("docker")
        .args(["compose", "--env-file"])
        .arg(fixture_env())
        .args(["config", "--format", "json"])
        .current_dir(server_dir)
        .output()
        .expect("docker must be installed to validate the shipped compose file");
    assert!(
        output.status.success(),
        "compose config failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("compose config is JSON")
}

#[test]
fn nvidia_override_renders_runtime_and_gpu_reservation() {
    let dir = temp_server_dir("nvidia");
    gpu::write_override(&dir, &Acceleration::Nvidia).unwrap();

    let config = render(&dir);
    let jellyfin = &config["services"]["jellyfin"];
    assert_eq!(jellyfin["runtime"], "nvidia");
    assert_eq!(jellyfin["environment"]["NVIDIA_DRIVER_CAPABILITIES"], "all");
    let devices = jellyfin["deploy"]["resources"]["reservations"]["devices"]
        .as_array()
        .expect("NVIDIA device reservation should render as a list");
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["driver"], "nvidia");
    assert_eq!(devices[0]["capabilities"], serde_json::json!(["gpu"]));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn amd_override_renders_render_device_and_group_add() {
    let dir = temp_server_dir("amd");
    gpu::write_override(
        &dir,
        &Acceleration::Amd {
            render_node: "/dev/dri/renderD128".to_string(),
            gids: vec![44, 122],
        },
    )
    .unwrap();

    let config = render(&dir);
    let jellyfin = &config["services"]["jellyfin"];
    let devices = jellyfin["devices"]
        .as_array()
        .expect("AMD device mount should render as a list");
    assert!(
        devices
            .iter()
            .any(|device| { device["source"] == "/dev/dri" && device["target"] == "/dev/dri" })
    );
    assert_eq!(jellyfin["group_add"], serde_json::json!(["44", "122"]));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn no_acceleration_removes_the_override_and_renders_cpu_only() {
    let dir = temp_server_dir("none");
    gpu::write_override(&dir, &Acceleration::Nvidia).unwrap();
    gpu::write_override(&dir, &Acceleration::None).unwrap();
    assert!(!dir.join("docker-compose.override.yml").exists());

    let config = render(&dir);
    let jellyfin = &config["services"]["jellyfin"];
    assert!(jellyfin.get("runtime").is_none());
    assert!(jellyfin.get("devices").is_none());
    assert!(jellyfin.get("group_add").is_none());
    assert!(
        jellyfin["environment"]
            .get("NVIDIA_DRIVER_CAPABILITIES")
            .is_none()
    );

    let _ = std::fs::remove_dir_all(&dir);
}
