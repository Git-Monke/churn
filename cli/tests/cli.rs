//! Spawns the real `churn-cli` binary against a tiny in-process HTTP server.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};

use serde_json::{Value, json};

#[derive(Clone, Debug)]
struct Request {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: String,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

struct Reply {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: String,
}

fn json_reply(status: u16, body: Value) -> Reply {
    Reply {
        status,
        headers: Vec::new(),
        body: body.to_string(),
    }
}

type Handler = dyn Fn(&Request, usize) -> Reply + Send + Sync;

struct Mock {
    url: String,
    requests: Arc<Mutex<Vec<Request>>>,
}

impl Mock {
    /// `handler` gets the request and how many earlier requests hit the same path.
    fn start(handler: impl Fn(&Request, usize) -> Reply + Send + Sync + 'static) -> Mock {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests: Arc<Mutex<Vec<Request>>> = Arc::default();
        let log = requests.clone();
        let handler: Arc<Handler> = Arc::new(handler);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let mut parts = line.split_whitespace();
                let method = parts.next().unwrap_or("").to_string();
                let path = parts.next().unwrap_or("").to_string();
                let mut headers = Vec::new();
                loop {
                    let mut header = String::new();
                    reader.read_line(&mut header).unwrap();
                    let header = header.trim_end();
                    if header.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = header.split_once(':') {
                        headers.push((k.trim().to_string(), v.trim().to_string()));
                    }
                }
                let length: usize = headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                    .and_then(|(_, v)| v.parse().ok())
                    .unwrap_or(0);
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let request = Request {
                    method,
                    path,
                    headers,
                    body: String::from_utf8_lossy(&body).into_owned(),
                };
                let seen = {
                    let mut log = log.lock().unwrap();
                    let bare = |p: &str| p.split('?').next().unwrap_or("").to_string();
                    let seen = log
                        .iter()
                        .filter(|r| bare(&r.path) == bare(&request.path))
                        .count();
                    log.push(request.clone());
                    seen
                };
                let reply = handler(&request, seen);
                let mut text = format!(
                    "HTTP/1.1 {} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n",
                    reply.status,
                    reply.body.len()
                );
                for (k, v) in &reply.headers {
                    text.push_str(&format!("{k}: {v}\r\n"));
                }
                text.push_str("\r\n");
                text.push_str(&reply.body);
                let _ = stream.write_all(text.as_bytes());
            }
        });
        Mock { url, requests }
    }

    fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    fn hits(&self, method: &str, prefix: &str) -> Vec<Request> {
        self.requests()
            .into_iter()
            .filter(|r| r.method == method && r.path.starts_with(prefix))
            .collect()
    }
}

fn not_found() -> Reply {
    json_reply(
        404,
        json!({ "error": { "code": "not_found", "message": "Not found" } }),
    )
}

struct Sandbox {
    dir: PathBuf,
}

impl Sandbox {
    fn new(name: &str) -> Sandbox {
        let dir = std::env::temp_dir().join(format!("churn-cli-it-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Sandbox { dir }
    }

    fn config(&self) -> PathBuf {
        self.dir.join("cfg").join("config.json")
    }

    fn write_config(&self, value: Value) {
        std::fs::create_dir_all(self.config().parent().unwrap()).unwrap();
        std::fs::write(self.config(), value.to_string()).unwrap();
    }

    fn read_config(&self) -> Value {
        serde_json::from_str(&std::fs::read_to_string(self.config()).unwrap()).unwrap()
    }

    fn logged_in(&self, server: &str) {
        self.write_config(json!({
            "server": server,
            "username": "jacob",
            "session": {
                "cookie": "c00kie", "userId": "u1", "name": "jacob",
                "isAdmin": false, "kind": "direct"
            }
        }));
    }

    fn run(&self, args: &[&str]) -> Output {
        self.run_with_stdin(args, "")
    }

    fn run_with_stdin(&self, args: &[&str], stdin: &str) -> Output {
        let mut child = Command::new(env!("CARGO_BIN_EXE_churn-cli"))
            .args(args)
            .env("CHURN_CLI_CONFIG", self.config())
            .env_remove("CHURN_SERVER")
            .env_remove("CHURN_PASSWORD")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(stdin.as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn stdout_json(output: &Output) -> Value {
    serde_json::from_slice(&output.stdout).unwrap_or_else(|e| {
        panic!(
            "stdout is not JSON ({e}): {}\nstderr: {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
    })
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn without_a_server_it_says_how_to_set_one() {
    let sandbox = Sandbox::new("noserver");
    let output = sandbox.run(&["library", "--json"]);
    assert_eq!(output.status.code(), Some(3));
    let error = stdout_json(&output);
    assert_eq!(error["code"], "no_server");
    assert!(
        error["next"]
            .as_str()
            .unwrap()
            .contains("churn-cli set-server")
    );

    let human = sandbox.run(&["library"]);
    assert_eq!(human.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&human.stderr).contains("Run: churn-cli set-server <url>"));
}

#[test]
fn set_server_checks_health_and_then_reports_logged_out() {
    let mock = Mock::start(|req, _| match req.path.as_str() {
        "/api/health" => json_reply(200, json!({ "status": "ok" })),
        _ => not_found(),
    });
    let sandbox = Sandbox::new("setserver");
    let output = sandbox.run(&["set-server", &format!("{}/api/", mock.url)]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    assert_eq!(sandbox.read_config()["server"], mock.url);
    assert_eq!(mode(&sandbox.config()), 0o600);

    let output = sandbox.run(&["search", "alien", "--json"]);
    assert_eq!(output.status.code(), Some(5));
    let error = stdout_json(&output);
    assert_eq!(error["code"], "logged_out");
    assert!(
        mock.hits("GET", "/api/search").is_empty(),
        "no request without a session"
    );
}

#[test]
fn set_server_refuses_something_that_is_not_churn() {
    let mock = Mock::start(|_, _| Reply {
        status: 200,
        headers: Vec::new(),
        body: "<html>router login</html>".into(),
    });
    let sandbox = Sandbox::new("notchurn");
    let output = sandbox.run(&["set-server", &mock.url]);
    assert_eq!(output.status.code(), Some(4));
    assert!(!sandbox.config().exists());
}

#[test]
fn login_caches_the_session_cookie_but_not_the_password() {
    let mock = Mock::start(|req, _| match (req.method.as_str(), req.path.as_str()) {
        ("POST", "/api/auth/login") => {
            let body: Value = serde_json::from_str(&req.body).unwrap();
            if body["password"] != "s3cret-pw" {
                return json_reply(
                    401,
                    json!({ "error": { "code": "invalid_credentials", "message": "Invalid username or password" } }),
                );
            }
            Reply {
                status: 200,
                headers: vec![(
                    "set-cookie",
                    "churn_session=tok123; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax".into(),
                )],
                body: json!({
                    "authenticated": true,
                    "user": { "id": "u1", "name": "jacob", "isAdmin": true },
                    "kind": "admin",
                    "expiresAt": "2026-12-14T00:00:00.000Z"
                })
                .to_string(),
            }
        }
        ("GET", "/api/library") => {
            if req.header("cookie") == Some("churn_session=tok123") {
                json_reply(
                    200,
                    json!({ "source": "jellyfin", "state": "ok", "items": [], "total": 0 }),
                )
            } else {
                json_reply(
                    401,
                    json!({ "error": { "code": "unauthenticated", "message": "Sign in to continue" } }),
                )
            }
        }
        _ => not_found(),
    });
    let sandbox = Sandbox::new("login");
    sandbox.write_config(json!({ "server": mock.url }));

    let wrong = sandbox.run_with_stdin(&["login", "jacob", "--password-stdin", "--json"], "nope\n");
    assert_eq!(
        wrong.status.code(),
        Some(1),
        "a wrong password is not a logged-out loop"
    );
    assert_eq!(stdout_json(&wrong)["code"], "invalid_credentials");

    let output = sandbox.run_with_stdin(&["login", "jacob", "--password-stdin"], "s3cret-pw\n");
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let text = std::fs::read_to_string(sandbox.config()).unwrap();
    assert!(!text.contains("s3cret-pw"));
    let config = sandbox.read_config();
    assert_eq!(config["session"]["cookie"], "tok123");
    assert_eq!(config["session"]["isAdmin"], true);
    assert_eq!(mode(&sandbox.config()), 0o600);

    let output = sandbox.run(&["library", "--json"]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    assert_eq!(stdout_json(&output)["state"], "ok");
}

#[test]
fn an_expired_session_says_to_log_in_again_and_is_forgotten() {
    let mock = Mock::start(|_, _| {
        json_reply(
            401,
            json!({ "error": { "code": "unauthenticated", "message": "Sign in to continue" } }),
        )
    });
    let sandbox = Sandbox::new("expired");
    sandbox.logged_in(&mock.url);

    let output = sandbox.run(&["requested", "--json"]);
    assert_eq!(output.status.code(), Some(5));
    let error = stdout_json(&output);
    assert_eq!(error["code"], "session_expired");
    assert!(error["message"].as_str().unwrap().contains("logged out"));
    assert_eq!(error["next"], "churn-cli login jacob --password-stdin");
    let config = sandbox.read_config();
    assert!(config.get("session").is_none());
    assert_eq!(config["username"], "jacob");

    // Second call does not even reach the server.
    let before = mock.requests().len();
    let output = sandbox.run(&["requested"]);
    assert_eq!(output.status.code(), Some(5));
    assert_eq!(mock.requests().len(), before);
    assert!(String::from_utf8_lossy(&output.stderr).contains("churn-cli login jacob"));
}

#[test]
fn releases_wait_polls_until_the_search_is_ready() {
    let mock = Mock::start(|req, seen| {
        if req.path != "/api/library/movies/7/releases" {
            return not_found();
        }
        let state = if seen == 0 { "searching" } else { "ready" };
        json_reply(
            200,
            json!({
                "kind": "movie", "service": "radarr", "targetId": 7,
                "state": state, "refreshing": false, "releaseCount": 1,
                "progress": { "finished": 1, "total": 2, "indexers": [] },
                "groups": [{
                    "tier": 2, "label": "1080p", "maxSeeders": 120, "lowSeeders": false,
                    "releases": [{
                        "id": "0123456789abcdef01234567", "title": "Movie.2020.1080p.WEB.H264",
                        "sizeBytes": 4_000_000_000_u64, "seasonLabel": "", "multiSeason": false,
                        "approved": true, "canGrab": true, "recommended": true,
                        "recommendation": "preferred", "rejections": [], "mappedEpisodeCount": 0,
                        "seeders": 120, "playback": { "rank": 0, "codec": "H.264" }
                    }]
                }]
            }),
        )
    });
    let sandbox = Sandbox::new("wait");
    sandbox.logged_in(&mock.url);

    let output = sandbox.run(&[
        "releases",
        "movie",
        "7",
        "--wait",
        "--timeout",
        "20",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    assert_eq!(stdout_json(&output)["state"], "ready");
    assert_eq!(mock.hits("GET", "/api/library/movies/7/releases").len(), 2);

    let human = sandbox.run(&["releases", "movie", "7"]);
    let text = String::from_utf8_lossy(&human.stdout);
    assert!(text.contains("0123456789abcdef01234567"), "{text}");
    assert!(text.contains("direct play"));
    assert!(text.contains("RECOMMENDED"));
    assert!(text.contains("churn-cli grab movie 7 <RELEASE>"));
}

#[test]
fn grab_show_names_the_search_that_found_the_release() {
    let mock = Mock::start(|req, _| match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/api/library/shows/sonarr/9/releases?season=2") => json_reply(
            200,
            json!({
                "kind": "series-season", "service": "sonarr", "targetId": 9, "seasonNumber": 2,
                "state": "ready", "refreshing": false, "releaseCount": 1,
                "groups": [{ "tier": 2, "label": "1080p", "lowSeeders": false, "releases": [{
                    "id": "aaaaaaaaaaaaaaaaaaaaaaaa", "title": "Show.S01-S03.1080p",
                    "sizeBytes": 1, "seasonLabel": "S01-S03", "multiSeason": true,
                    "approved": true, "canGrab": true, "recommended": false, "rejections": [],
                    "mappedEpisodeCount": 30, "searchSeasonNumber": 0
                }] }]
            }),
        ),
        ("POST", "/api/library/shows/sonarr/9/releases/grab") => json_reply(
            200,
            json!({ "status": "grabbed", "title": "Show.S01-S03.1080p" }),
        ),
        _ => not_found(),
    });
    let sandbox = Sandbox::new("grabshow");
    sandbox.logged_in(&mock.url);

    let output = sandbox.run(&[
        "grab",
        "show",
        "9",
        "--season",
        "2",
        "aaaaaaaaaaaaaaaaaaaaaaaa",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let grabs = mock.hits("POST", "/api/library/shows/sonarr/9/releases/grab");
    assert_eq!(grabs.len(), 1);
    let body: Value = serde_json::from_str(&grabs[0].body).unwrap();
    assert_eq!(
        body,
        json!({ "seasonNumber": 0, "releaseId": "aaaaaaaaaaaaaaaaaaaaaaaa" })
    );

    let missing = sandbox.run(&[
        "grab",
        "show",
        "9",
        "--season",
        "2",
        "bbbbbbbbbbbbbbbbbbbbbbbb",
        "--json",
    ]);
    assert_eq!(missing.status.code(), Some(1));
    assert_eq!(stdout_json(&missing)["code"], "release_not_found");
}

#[test]
fn destructive_commands_need_yes_and_send_nothing_without_it() {
    let mock = Mock::start(|req, _| match (req.method.as_str(), req.path.as_str()) {
        ("DELETE", "/api/library/requested/radarr/5") => json_reply(
            200,
            json!({ "status": "cancelled", "service": "radarr", "kind": "movie", "id": 5, "queueRemoved": 0 }),
        ),
        _ => not_found(),
    });
    let sandbox = Sandbox::new("destructive");
    sandbox.logged_in(&mock.url);

    let output = sandbox.run(&["delete", "requested", "radarr", "5", "--json"]);
    assert_eq!(output.status.code(), Some(2));
    let error = stdout_json(&output);
    assert_eq!(error["code"], "confirmation_required");
    assert!(error["next"].as_str().unwrap().ends_with("--yes"));
    assert!(mock.requests().is_empty());

    let output = sandbox.run(&["delete", "requested", "radarr", "5", "--yes"]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    assert_eq!(
        mock.hits("DELETE", "/api/library/requested/radarr/5").len(),
        1
    );
}

#[test]
fn request_prints_the_id_the_release_commands_take() {
    let mock = Mock::start(|req, _| match (req.method.as_str(), req.path.as_str()) {
        ("POST", "/api/requests") => {
            let body: Value = serde_json::from_str(&req.body).unwrap();
            assert_eq!(body, json!({ "kind": "movie", "tmdbId": 603 }));
            json_reply(
                200,
                json!({ "status": "added", "service": "radarr", "title": "The Matrix", "year": 1999, "id": 42, "searching": true }),
            )
        }
        _ => not_found(),
    });
    let sandbox = Sandbox::new("request");
    sandbox.logged_in(&mock.url);
    let output = sandbox.run(&["request", "movie", "tmdb:603"]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("radarr id 42"), "{text}");
    assert!(text.contains("churn-cli releases movie 42 --wait"));
}

#[test]
fn server_errors_pass_through_with_their_code() {
    let mock = Mock::start(|_, _| {
        json_reply(
            409,
            json!({ "error": { "code": "disk_share_exceeded", "message": "This would exceed your disk share" } }),
        )
    });
    let sandbox = Sandbox::new("conflict");
    sandbox.logged_in(&mock.url);
    let output = sandbox.run(&["grab", "movie", "3", "0123456789abcdef01234567", "--json"]);
    assert_eq!(output.status.code(), Some(1));
    let error = stdout_json(&output);
    assert_eq!(error["code"], "disk_share_exceeded");
    assert_eq!(error["message"], "This would exceed your disk share");
}

#[test]
fn usage_errors_exit_2() {
    let sandbox = Sandbox::new("usage");
    assert_eq!(
        sandbox.run(&["library", "--season", "1"]).status.code(),
        Some(2)
    );
    assert_eq!(sandbox.run(&["frobnicate"]).status.code(), Some(2));
    assert_eq!(
        sandbox.run(&["releases", "show", "3"]).status.code(),
        Some(2),
        "--season is required"
    );
    assert_eq!(sandbox.run(&["help"]).status.code(), Some(0));
    assert_eq!(sandbox.run(&["agent-brief"]).status.code(), Some(0));
    let brief = sandbox.run(&["agent-brief", "--format", "json"]);
    assert!(stdout_json(&brief)["commands"].as_array().unwrap().len() > 30);
    assert!(
        !sandbox.config().exists(),
        "help and agent-brief write nothing"
    );
}

#[test]
fn search_limit_and_year_narrow_the_results() {
    let mock = Mock::start(|req, _| {
        if !req.path.starts_with("/api/search") {
            return not_found();
        }
        let result = |title: &str, year: i64, tmdb: i64| {
            json!({ "key": format!("m{tmdb}"), "kind": "movie", "service": "radarr",
                    "title": title, "year": year, "tmdbId": tmdb, "inLibrary": false })
        };
        json_reply(
            200,
            json!({
                "query": "the odyssey", "searchedAt": "2026-12-13T00:00:00Z",
                "services": [],
                "results": [
                    result("The Odyssey", 2026, 1),
                    result("The Odyssey", 1997, 2),
                    result("The Odyssey", 2026, 3),
                    result("2001: A Space Odyssey", 1968, 4),
                ]
            }),
        )
    });
    let sandbox = Sandbox::new("searchlimit");
    sandbox.logged_in(&mock.url);

    let output = sandbox.run(&[
        "search", "the", "odyssey", "--year", "2026", "--limit", "1", "--json",
    ]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let body = stdout_json(&output);
    assert_eq!(body["matched"], 2);
    let results = body["results"].as_array().unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0]["tmdbId"], 1);

    let human = sandbox.run(&["search", "the odyssey", "--limit", "2"]);
    let text = String::from_utf8_lossy(&human.stdout);
    assert!(text.contains("Showing 2 of 4"), "{text}");
}

fn release_json(id: &str, title: &str, source: &str, cam: bool, size: u64, seeders: i64) -> Value {
    json!({
        "id": id, "title": title, "sizeBytes": size, "seasonLabel": "", "multiSeason": false,
        "approved": true, "canGrab": true, "recommended": false, "rejections": [],
        "mappedEpisodeCount": 0, "seeders": seeders, "source": source, "cam": cam,
        "playback": { "rank": 0 }
    })
}

fn odyssey_releases() -> Value {
    json!({
        "kind": "movie", "service": "radarr", "targetId": 7, "state": "ready",
        "refreshing": false, "releaseCount": 5,
        "groups": [
            { "tier": 1, "label": "720p", "lowSeeders": false, "releases": [
                release_json("a00000000000000000000001", "The Odyssey 2026 720p BRRip", "bluray", false, 1_600_000_000, 100),
            ] },
            { "tier": 2, "label": "1080p", "lowSeeders": false, "releases": [
                release_json("a00000000000000000000002", "The Odyssey 2026 1080p WEBRip x264", "webrip", false, 3_000_000_000, 80),
                release_json("a00000000000000000000003", "The Odyssey 2026 1080p BluRay x264", "bluray", false, 9_000_000_000, 60),
                release_json("a00000000000000000000004", "The Odyssey 2026 1080p AMZN WEB-DL", "webdl", false, 4_000_000_000, 40),
                release_json("a00000000000000000000005", "The.Odyssey.2026.1080p.TELESYNC.HEVC-SPLiCE", "telesync", true, 2_000_000_000, 900),
            ] }
        ]
    })
}

#[test]
fn release_filters_narrow_the_options_and_say_what_they_hid() {
    let mock = Mock::start(|req, _| match req.path.as_str() {
        "/api/library/movies/7/releases" => json_reply(200, odyssey_releases()),
        _ => not_found(),
    });
    let sandbox = Sandbox::new("relfilters");
    sandbox.logged_in(&mock.url);

    let output = sandbox.run(&[
        "releases",
        "movie",
        "7",
        "--quality",
        "1080p",
        "--no-cam",
        "--max-size",
        "5GB",
        "--limit",
        "1",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let body = stdout_json(&output);
    let groups = body["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 1);
    let ids: Vec<&str> = groups[0]["releases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["a00000000000000000000002"]);
    assert_eq!(body["releaseCount"], 1);
    assert_eq!(body["filters"]["hidden"], 4);
    assert_eq!(body["filters"]["applied"]["noCam"], true);

    let web = stdout_json(&sandbox.run(&["releases", "movie", "7", "--source", "web", "--json"]));
    let sources: Vec<&str> = web["groups"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|g| g["releases"].as_array().unwrap())
        .map(|r| r["source"].as_str().unwrap())
        .collect();
    assert_eq!(sources, ["webrip", "webdl"]);

    let none = sandbox.run(&["releases", "movie", "7", "--min-seeders", "5000"]);
    assert!(
        String::from_utf8_lossy(&none.stdout)
            .contains("None of the releases match the filters (5 hidden)")
    );

    assert_eq!(
        sandbox
            .run(&["releases", "movie", "7", "--quality", "8k"])
            .status
            .code(),
        Some(2)
    );
    assert_eq!(
        sandbox
            .run(&["releases", "movie", "7", "--source", "vhs"])
            .status
            .code(),
        Some(2)
    );
}

#[test]
fn cam_releases_are_spelled_out_in_the_table() {
    let mock = Mock::start(|req, _| match req.path.as_str() {
        "/api/library/movies/7/releases" => json_reply(200, odyssey_releases()),
        _ => not_found(),
    });
    let sandbox = Sandbox::new("camtable");
    sandbox.logged_in(&mock.url);
    let output = sandbox.run(&["releases", "movie", "7", "--quality", "1080p"]);
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(text.contains("SOURCE"), "{text}");
    assert!(text.contains("TELESYNC (cam)"), "{text}");
    assert!(text.contains("The.Odyssey.2026.1080p.TELESYNC.HEVC-SPLiCE"));
}
