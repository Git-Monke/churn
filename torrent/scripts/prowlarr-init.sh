#!/bin/sh
# Runs once after Prowlarr and qBittorrent have started.
#
# Reads Prowlarr's generated API key, the qBittorrent API key seeded by
# qbittorrent-init, and the Sonarr/Radarr API keys written by the server stack,
# then wires the stack together through their APIs:
#
#   * creates the qBittorrent categories (`prowlarr`, `tv`, `movies`),
#   * registers qBittorrent as a Prowlarr download client,
#   * enables a set of public indexers (EZTV, YTS, The Pirate Bay, 1337x,
#     LimeTorrents, Torrent Downloads and Uindex) so searches work immediately,
#   * registers Sonarr and Radarr as Prowlarr applications (so Prowlarr pushes
#     its indexers to them) and keeps their sync categories free of adult
#     6000-series categories,
#   * registers FlareSolverr as a Prowlarr indexer proxy and tags the managed
#     indexers so Cloudflare-protected sites such as EZTV work, and
#   * registers qBittorrent in Sonarr and Radarr using the `tv`/`movies`
#     categories.
#
# Each default indexer is seeded once and then recorded, so one that was turned
# off or removed in churn or Prowlarr stays that way on later runs.
#
# Every step is idempotent. Existing download clients are updated as well as
# created, so a rotated qBittorrent API key is picked up on rerun.
#
# Same-machine assumption: Sonarr and Radarr run in the server stack on this
# same host, so their keys are read from ../server/config (mounted below) and
# all cross-stack URLs go through HOST_IP. For separate machines, see README.
set -eu

prowlarr=${PROWLARR_URL:-http://localhost:9696}
qbittorrent=${QBITTORRENT_URL:-http://localhost:8080}
flaresolverr=${FLARESOLVERR_URL:-http://localhost:8191}
flaresolverr_tag=flaresolverr
prowlarr_config=${PROWLARR_CONFIG_ROOT:-/prowlarr-config}/config.xml
# Kept beside Prowlarr's own config, so wiping that config also resets seeding.
seeded_indexers=${PROWLARR_CONFIG_ROOT:-/prowlarr-config}/.churn-seeded-indexers
qbittorrent_config=${QBITTORRENT_CONFIG_ROOT:-/qbittorrent-config}/qBittorrent/qBittorrent.conf
sonarr_config=${SONARR_CONFIG_ROOT:-/sonarr-config}/config.xml
radarr_config=${RADARR_CONFIG_ROOT:-/radarr-config}/config.xml
timeout=${INIT_TIMEOUT_SECONDS:-180}
servarr_timeout=${SERVARR_TIMEOUT_SECONDS:-90}
host_ip=${HOST_IP:-}

wait_for() {
    what=$1
    shift
    started=$(date +%s)
    until "$@" >/dev/null 2>&1; do
        if [ $(($(date +%s) - started)) -ge "$timeout" ]; then
            echo "timed out after ${timeout}s waiting for $what" >&2
            return 1
        fi
        sleep 2
    done
}

read_key() {
    sed -n 's:.*<ApiKey>\([^<]*\)</ApiKey>.*:\1:p' "$1" | head -n 1
}

# Prowlarr/Sonarr/Radarr serialize API lists as pretty-printed arrays. Extract
# the id of the object with the requested implementation, so an existing
# download client can be updated instead of skipped.
json_id_for_implementation() {
    implementation=$1
    awk -v wanted="$implementation" '
        /^  \},?$/ {
            if (match_impl && id != "") print id
            match_impl = 0
            id = ""
            next
        }
        {
            if ($0 ~ "\"implementation\"[[:space:]]*:[[:space:]]*\"" wanted "\"") match_impl = 1
            if (match($0, /"id"[[:space:]]*:[[:space:]]*[0-9]+/)) {
                value = substr($0, RSTART, RLENGTH)
                sub(/^.*:[[:space:]]*/, "", value)
                id = value
            }
        }
    '
}

# Pull the pretty-printed top-level provider object for a given name. The
# object boundaries are the two-space-indented braces Prowlarr emits.
json_object_for_name() {
    wanted=$1
    awk -v wanted="$wanted" '
        /^  \},?$/ {
            if (match_name) printf "%s", object
            object = ""
            match_name = 0
            next
        }
        {
            object = object $0 "\n"
            if ($0 ~ "\"name\"[[:space:]]*:[[:space:]]*\"" wanted "\"") match_name = 1
        }
    '
}

# Only the top-level object's id is the provider id. Nested resources such as
# IndexerCapabilityResource also serialize an id (usually 0), so match the
# four-space property indentation instead of any indented "id" line.
json_id_from_object() {
    sed -n 's/^    "id"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\),\{0,1\}[[:space:]]*$/\1/p' | head -n 1
}

# Read a top-level string or boolean from a single provider object.
json_string_for_key() {
    key=$1
    sed -n 's/^  "'"$key"'"[[:space:]]*:[[:space:]]*"\(.*\)",*[[:space:]]*$/\1/p' | head -n 1
}

json_bool_for_key() {
    key=$1
    sed -n 's/^  "'"$key"'"[[:space:]]*:[[:space:]]*\([^,]*\),*[[:space:]]*$/\1/p' | head -n 1
}

# Read a top-level numeric array (for example `tags`), keeping it valid JSON.
json_array_for_key() {
    key=$1
    awk -v key="$key" '
        !in_array && index($0, "\"" key "\"") && index($0, "[") { in_array = 1 }
        in_array {
            line = $0
            opening = index(line, "[")
            if (opening > 0) {
                line = substr(line, opening + 1)
            }
            while (match(line, /[0-9]+/)) {
                value = substr(line, RSTART, RLENGTH)
                values = (values == "" ? value : values "," value)
                line = substr(line, RSTART + RLENGTH)
            }
            if (index(line, "]")) in_array = 0
        }
        END { printf "[%s]", values }
    '
}

# Tags serialize as flat `{ "id": ..., "label": ... }` objects.
json_id_for_label() {
    wanted=$1
    awk -v wanted="$wanted" '
        /^  \},?$/ {
            if (match_label && id != "") print id
            match_label = 0
            id = ""
            next
        }
        {
            if ($0 ~ "\"label\"[[:space:]]*:[[:space:]]*\"" wanted "\"") match_label = 1
            if (match($0, /"id"[[:space:]]*:[[:space:]]*[0-9]+/)) {
                value = substr($0, RSTART, RLENGTH)
                sub(/^.*:[[:space:]]*/, "", value)
                id = value
            }
        }
    '
}

# ---------------------------------------------------------------- Prowlarr key
# Prowlarr writes its API key to config.xml during first startup.
started=$(date +%s)
api_key=
while [ -z "$api_key" ]; do
    if [ -s "$prowlarr_config" ]; then
        api_key=$(read_key "$prowlarr_config")
    fi
    if [ -n "$api_key" ]; then
        break
    fi
    if [ $(($(date +%s) - started)) -ge "$timeout" ]; then
        echo "timed out after ${timeout}s waiting for Prowlarr's API key" >&2
        exit 1
    fi
    sleep 2
done

# qBittorrent 5.x stores the API key under [WebUI] as APIKey=. Older churn
# releases wrote WebUI\APIKey under [Preferences]; accept that as a fallback
# while qbittorrent-init migrates it.
qbittorrent_key=$(awk '
    /^\[/ { in_webui = ($0 == "[WebUI]"); next }
    in_webui && /^APIKey=/ { sub(/^APIKey=/, ""); print; exit }
' "$qbittorrent_config")
if [ -z "$qbittorrent_key" ]; then
    qbittorrent_key=$(sed -n 's:^WebUI\\APIKey=\(.*\)$:\1:p' "$qbittorrent_config" | head -n 1)
fi
if [ -z "$qbittorrent_key" ]; then
    echo "no qBittorrent API key in $qbittorrent_config" >&2
    exit 1
fi

wait_for "Prowlarr's API" \
    curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/system/status"
wait_for "qBittorrent's API" \
    curl -fsS -H "Authorization: Bearer $qbittorrent_key" "$qbittorrent/api/v2/app/webapiVersion"

# ------------------------------------------------------- qBittorrent categories
categories=$(curl -fsS -H "Authorization: Bearer $qbittorrent_key" \
    "$qbittorrent/api/v2/torrents/categories")
for category in prowlarr tv movies; do
    if printf '%s' "$categories" | grep -q "\"$category\""; then
        continue
    fi
    curl -fsS -X POST \
        -H "Authorization: Bearer $qbittorrent_key" \
        --data-urlencode "category=$category" \
        --data-urlencode "savePath=" \
        "$qbittorrent/api/v2/torrents/createCategory" >/dev/null
    echo "created qBittorrent category $category"
done

# ------------------------------------------------ Prowlarr download client
existing_id=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/downloadclient" \
    | json_id_for_implementation QBittorrent)
if [ -n "$existing_id" ]; then
    method=PUT
    target="$prowlarr/api/v1/downloadclient/$existing_id"
    id_field="\"id\": $existing_id,"
    message="updated qBittorrent in Prowlarr"
else
    method=POST
    target="$prowlarr/api/v1/downloadclient"
    id_field=
    message="registered qBittorrent as a Prowlarr download client"
fi
payload=$(mktemp)
trap 'rm -f "$payload"' EXIT INT TERM
cat >"$payload" <<EOF
{
  $id_field
  "enable": true,
  "protocol": "torrent",
  "priority": 1,
  "name": "qBittorrent",
  "implementation": "QBittorrent",
  "configContract": "QBittorrentSettings",
  "tags": [],
  "categories": [],
  "fields": [
    { "name": "host", "value": "localhost" },
    { "name": "port", "value": 8080 },
    { "name": "useSsl", "value": false },
    { "name": "urlBase", "value": "" },
    { "name": "apiKey", "value": "$qbittorrent_key" },
    { "name": "username", "value": "" },
    { "name": "password", "value": "" },
    { "name": "category", "value": "prowlarr" },
    { "name": "priority", "value": 0 },
    { "name": "initialState", "value": 0 },
    { "name": "sequentialOrder", "value": false },
    { "name": "firstAndLast", "value": false },
    { "name": "contentLayout", "value": 0 }
  ]
}
EOF

curl -fsS -X "$method" \
    -H "X-Api-Key: $api_key" \
    -H "Content-Type: application/json" \
    --data-binary "@$payload" \
    "$target" >/dev/null

echo "$message"

# ---------------------------------------------------- FlareSolverr indexer proxy
# FlareSolverr only wakes up when Prowlarr detects a Cloudflare challenge, so
# tagging every managed indexer is safe and also covers EZTV's intermittent
# challenges. The proxy is optional: if FlareSolverr is unavailable, keep the
# rest of the stack wiring working.
flaresolverr_tag_id=
if wait_for "FlareSolverr's API" \
    curl -fsS -X POST \
    -H "Content-Type: application/json" \
    --data '{"cmd":"sessions.list"}' \
    "${flaresolverr%/}/v1"; then
    flaresolverr_host=${flaresolverr%/}/
    flaresolverr_tag_id=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/tag" \
        | json_id_for_label "$flaresolverr_tag")
    if [ -z "$flaresolverr_tag_id" ]; then
        curl -fsS -X POST \
            -H "X-Api-Key: $api_key" \
            -H "Content-Type: application/json" \
            --data "{\"label\":\"$flaresolverr_tag\"}" \
            "$prowlarr/api/v1/tag" >/dev/null
        flaresolverr_tag_id=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/tag" \
            | json_id_for_label "$flaresolverr_tag")
    fi

    if [ -z "$flaresolverr_tag_id" ]; then
        echo "warning: could not create Prowlarr tag '$flaresolverr_tag'" >&2
    else
        existing_id=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/indexerProxy" \
            | json_id_for_implementation FlareSolverr)
        if [ -n "$existing_id" ]; then
            method=PUT
            target="$prowlarr/api/v1/indexerProxy/$existing_id"
            id_field="\"id\": $existing_id,"
            message="updated FlareSolverr as a Prowlarr indexer proxy"
        else
            method=POST
            target="$prowlarr/api/v1/indexerProxy"
            id_field=
            message="registered FlareSolverr as a Prowlarr indexer proxy"
        fi
        payload=$(mktemp)
        cat >"$payload" <<EOF
{
  $id_field
  "name": "FlareSolverr",
  "implementation": "FlareSolverr",
  "implementationName": "FlareSolverr",
  "configContract": "FlareSolverrSettings",
  "tags": [$flaresolverr_tag_id],
  "fields": [
    { "name": "host", "value": "$flaresolverr_host" },
    { "name": "requestTimeout", "value": 60 }
  ]
}
EOF
        if curl -fsS -X "$method" \
            -H "X-Api-Key: $api_key" \
            -H "Content-Type: application/json" \
            --data-binary "@$payload" \
            "$target" >/dev/null; then
            echo "$message"
        else
            flaresolverr_tag_id=
            echo "warning: could not configure FlareSolverr in Prowlarr" >&2
        fi
        rm -f "$payload"
    fi
else
    echo "warning: FlareSolverr is not reachable at $flaresolverr; skipping proxy setup" >&2
fi

# --------------------------------------------------------- Prowlarr indexers
# Public indexers need no credentials. Add them disabled first so Prowlarr's
# create-time connectivity test cannot prevent the rest of the wiring; then
# enable them through the bulk endpoint, which does not run a connectivity test.
# That matters for indexers that are temporarily blocked by Cloudflare (EZTV).
write_indexer_payload() {
    file=$1
    name=$2
    definition=$3
    base_url=$4
    cat >"$file" <<EOF
{
  "enable": false,
  "name": "$name",
  "implementation": "Cardigann",
  "implementationName": "Cardigann",
  "configContract": "CardigannSettings",
  "appProfileId": 1,
  "priority": 25,
  "tags": [],
  "fields": [
    { "name": "definitionFile", "value": "$definition" },
    { "name": "baseUrl", "value": "$base_url" }
  ]
}
EOF
}

ensure_indexer() {
    name=$1
    definition=$2
    base_url=$3

    existing=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/indexer" \
        | json_object_for_name "$name")
    if [ -n "$existing" ]; then
        id=$(printf '%s\n' "$existing" | json_id_from_object)
        if [ -z "$id" ]; then
            echo "could not determine the Prowlarr id for $name" >&2
            return 1
        fi
        if printf '%s\n' "$existing" | grep -Eq '"enable"[[:space:]]*:[[:space:]]*true'; then
            echo "$name is already enabled in Prowlarr; ensuring its proxy tag"
        else
            echo "$name exists in Prowlarr but is disabled; trying to enable it"
        fi
    else
        payload=$(mktemp)
        write_indexer_payload "$payload" "$name" "$definition" "$base_url"
        if ! curl -fsS -X POST \
            -H "X-Api-Key: $api_key" \
            -H "Content-Type: application/json" \
            --data-binary "@$payload" \
            "$prowlarr/api/v1/indexer" >/dev/null; then
            rm -f "$payload"
            echo "could not add $name to Prowlarr" >&2
            return 1
        fi
        rm -f "$payload"

        existing=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/indexer" \
            | json_object_for_name "$name")
        id=$(printf '%s\n' "$existing" | json_id_from_object)
        if [ -z "$id" ]; then
            echo "added $name to Prowlarr but could not find its id" >&2
            return 1
        fi
        echo "added $name to Prowlarr (disabled)"
    fi

    tags_field=
    if [ -n "$flaresolverr_tag_id" ]; then
        tags_field=",
  \"tags\": [$flaresolverr_tag_id],
  \"applyTags\": \"add\""
    fi

    payload=$(mktemp)
    cat >"$payload" <<EOF
{
  "ids": [$id],
  "enable": true$tags_field
}
EOF
    if ! curl -fsS -X PUT \
        -H "X-Api-Key: $api_key" \
        -H "Content-Type: application/json" \
        --data-binary "@$payload" \
        "$prowlarr/api/v1/indexer/bulk" >/dev/null; then
        rm -f "$payload"
        echo "warning: could not enable $name in Prowlarr" >&2
        return 1
    fi
    rm -f "$payload"

    existing=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/indexer" \
        | json_object_for_name "$name")
    if printf '%s\n' "$existing" | grep -Eq '"enable"[[:space:]]*:[[:space:]]*true'; then
        echo "enabled $name in Prowlarr"
    else
        echo "warning: $name is still disabled in Prowlarr" >&2
        return 1
    fi
}

# An indexer seeded by an earlier run belongs to the user now: never add it back
# and never change whether it is enabled. Only keep its FlareSolverr tag.
retag_seeded_indexer() {
    name=$1

    # Fetch before parsing: a failed request must not look like a removal.
    all=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/indexer") || return 1
    existing=$(printf '%s\n' "$all" | json_object_for_name "$name")
    if [ -z "$existing" ]; then
        echo "$name was removed from Prowlarr; leaving it out"
        return 0
    fi
    id=$(printf '%s\n' "$existing" | json_id_from_object)
    if [ -n "$id" ] && [ -n "$flaresolverr_tag_id" ]; then
        if ! curl -fsS -X PUT \
            -H "X-Api-Key: $api_key" \
            -H "Content-Type: application/json" \
            --data-binary "{\"ids\": [$id], \"tags\": [$flaresolverr_tag_id], \"applyTags\": \"add\"}" \
            "$prowlarr/api/v1/indexer/bulk" >/dev/null; then
            echo "warning: could not tag $name for FlareSolverr" >&2
            return 1
        fi
    fi
    echo "$name was set up before; keeping its current state"
}

# Cloudflare returns HTTP 451 (Unavailable For Legal Reasons) for some sites
# from countries with court-ordered blocks (for example EZTV, 1337x, YTS and
# The Pirate Bay from a Dutch exit). FlareSolverr cannot solve a 451, so those
# indexers only work when the VPN exit country has no such block. churn writes
# the chosen exit location to SERVER_COUNTRIES (SERVER_REGIONS for Private
# Internet Access); change it in torrent/.env to pin a different exit.
#
# Override with PROWLARR_INDEXERS in torrent/.env, e.g. "eztv,yts".
indexers=$(printf '%s' "${PROWLARR_INDEXERS:-eztv,yts,thepiratebay,1337x,limetorrents,torrentdownloads,uindex}" | tr -d '[:space:]')
old_ifs=$IFS
IFS=,
for indexer in $indexers; do
    case "$indexer" in
        1337x) name=1337x; base_url=https://1337x.to/ ;;
        eztv) name=EZTV; base_url=https://eztvx.to/ ;;
        yts) name=YTS; base_url=https://yts.gg/ ;;
        thepiratebay) name="The Pirate Bay"; base_url=https://thepiratebay.org/ ;;
        limetorrents) name=LimeTorrents; base_url=https://www.limetorrents.fun/ ;;
        torrentdownloads) name="Torrent Downloads"; base_url=https://www.torrentdownloads.pro/ ;;
        torrentdownload) name=TorrentDownload; base_url=https://www.torrentdownload.info/ ;;
        uindex) name=Uindex; base_url=https://uindex.org/ ;;
        "") continue ;;
        *)
            echo "unknown indexer '$indexer' in PROWLARR_INDEXERS; skipping" >&2
            continue
            ;;
    esac
    if [ -f "$seeded_indexers" ] && grep -Fqx -- "$indexer" "$seeded_indexers"; then
        retag_seeded_indexer "$name" || true
    elif ensure_indexer "$name" "$indexer" "$base_url"; then
        printf '%s\n' "$indexer" >>"$seeded_indexers" \
            || echo "warning: could not record $name in $seeded_indexers" >&2
    fi
done
IFS=$old_ifs

# ------------------------------------------------- Sonarr and Radarr wiring
if [ -z "$host_ip" ]; then
    echo "HOST_IP is not set; skipping Sonarr/Radarr wiring" >&2
    exit 0
fi

sonarr_url=${SONARR_URL:-http://$host_ip:8989}
radarr_url=${RADARR_URL:-http://$host_ip:7878}
prowlarr_external=${PROWLARR_EXTERNAL_URL:-http://$host_ip:9696}

# The server stack may still be starting on a first run: give it a moment.
started=$(date +%s)
while [ ! -s "$sonarr_config" ] && [ ! -s "$radarr_config" ]; do
    if [ $(($(date +%s) - started)) -ge "$servarr_timeout" ]; then
        echo "no Sonarr/Radarr config found after ${servarr_timeout}s; skipping" >&2
        echo "start the server stack, then: docker compose run --rm prowlarr-init" >&2
        exit 0
    fi
    sleep 2
done

sonarr_key=
if [ -s "$sonarr_config" ]; then
    sonarr_key=$(read_key "$sonarr_config")
fi
radarr_key=
if [ -s "$radarr_config" ]; then
    radarr_key=$(read_key "$radarr_config")
fi

register_sonarr_application() {
    existing_id=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/applications" \
        | json_id_for_implementation Sonarr)
    app_name=Sonarr
    app_enable=true
    app_tags='[]'
    if [ -n "$existing_id" ]; then
        existing=$(curl -fsS -H "X-Api-Key: $api_key" \
            "$prowlarr/api/v1/applications/$existing_id")
        existing_name=$(printf '%s\n' "$existing" | json_string_for_key name)
        existing_enable=$(printf '%s\n' "$existing" | json_bool_for_key enable)
        existing_tags=$(printf '%s\n' "$existing" | json_array_for_key tags)
        [ -n "$existing_name" ] && app_name=$existing_name
        case "$existing_enable" in
            true|false) app_enable=$existing_enable ;;
        esac
        [ -n "$existing_tags" ] && app_tags=$existing_tags
        method=PUT
        target="$prowlarr/api/v1/applications/$existing_id"
        id_field="\"id\": $existing_id,"
        message="updated Sonarr's Prowlarr sync categories (adult categories excluded)"
    else
        method=POST
        target="$prowlarr/api/v1/applications"
        id_field=
        message="registered Sonarr as a Prowlarr application (adult categories excluded)"
    fi
    payload=$(mktemp)
    cat >"$payload" <<EOF
{
  $id_field
  "enable": $app_enable,
  "syncLevel": "fullSync",
  "name": "$app_name",
  "implementation": "Sonarr",
  "configContract": "SonarrSettings",
  "tags": $app_tags,
  "fields": [
    { "name": "prowlarrUrl", "value": "$prowlarr_external" },
    { "name": "baseUrl", "value": "$sonarr_url" },
    { "name": "apiKey", "value": "$sonarr_key" },
    { "name": "syncCategories", "value": [5000, 5010, 5020, 5030, 5040, 5045, 5050, 5090] },
    { "name": "animeSyncCategories", "value": [5070] },
    { "name": "syncAnimeStandardFormatSearch", "value": true }
  ]
}
EOF
    curl -fsS -X "$method" \
        -H "X-Api-Key: $api_key" \
        -H "Content-Type: application/json" \
        --data-binary "@$payload" \
        "$target" >/dev/null
    rm -f "$payload"
    echo "$message"
}

register_radarr_application() {
    existing_id=$(curl -fsS -H "X-Api-Key: $api_key" "$prowlarr/api/v1/applications" \
        | json_id_for_implementation Radarr)
    app_name=Radarr
    app_enable=true
    app_tags='[]'
    if [ -n "$existing_id" ]; then
        existing=$(curl -fsS -H "X-Api-Key: $api_key" \
            "$prowlarr/api/v1/applications/$existing_id")
        existing_name=$(printf '%s\n' "$existing" | json_string_for_key name)
        existing_enable=$(printf '%s\n' "$existing" | json_bool_for_key enable)
        existing_tags=$(printf '%s\n' "$existing" | json_array_for_key tags)
        [ -n "$existing_name" ] && app_name=$existing_name
        case "$existing_enable" in
            true|false) app_enable=$existing_enable ;;
        esac
        [ -n "$existing_tags" ] && app_tags=$existing_tags
        method=PUT
        target="$prowlarr/api/v1/applications/$existing_id"
        id_field="\"id\": $existing_id,"
        message="updated Radarr's Prowlarr sync categories (adult categories excluded)"
    else
        method=POST
        target="$prowlarr/api/v1/applications"
        id_field=
        message="registered Radarr as a Prowlarr application (adult categories excluded)"
    fi
    payload=$(mktemp)
    cat >"$payload" <<EOF
{
  $id_field
  "enable": $app_enable,
  "syncLevel": "fullSync",
  "name": "$app_name",
  "implementation": "Radarr",
  "configContract": "RadarrSettings",
  "tags": $app_tags,
  "fields": [
    { "name": "prowlarrUrl", "value": "$prowlarr_external" },
    { "name": "baseUrl", "value": "$radarr_url" },
    { "name": "apiKey", "value": "$radarr_key" },
    { "name": "syncCategories", "value": [2000, 2010, 2020, 2030, 2040, 2045, 2050, 2060, 2070, 2080, 2090] }
  ]
}
EOF
    curl -fsS -X "$method" \
        -H "X-Api-Key: $api_key" \
        -H "Content-Type: application/json" \
        --data-binary "@$payload" \
        "$target" >/dev/null
    rm -f "$payload"
    echo "$message"
}

# Sonarr/Radarr reach qBittorrent through the host, since qBittorrent only
# listens inside gluetun's namespace.
qbittorrent_host=${QBITTORRENT_HOST:-$host_ip}
qbittorrent_port=${QBITTORRENT_PORT:-8080}

register_sonarr_download_client() {
    existing_id=$(curl -fsS -H "X-Api-Key: $sonarr_key" "$sonarr_url/api/v3/downloadclient" \
        | json_id_for_implementation QBittorrent)
    if [ -n "$existing_id" ]; then
        method=PUT
        target="$sonarr_url/api/v3/downloadclient/$existing_id"
        id_field="\"id\": $existing_id,"
        message="updated qBittorrent in Sonarr (category tv)"
    else
        method=POST
        target="$sonarr_url/api/v3/downloadclient"
        id_field=
        message="registered qBittorrent as a Sonarr download client (category tv)"
    fi
    payload=$(mktemp)
    cat >"$payload" <<EOF
{
  $id_field
  "enable": true,
  "protocol": "torrent",
  "priority": 1,
  "name": "qBittorrent",
  "implementation": "QBittorrent",
  "configContract": "QBittorrentSettings",
  "tags": [],
  "fields": [
    { "name": "host", "value": "$qbittorrent_host" },
    { "name": "port", "value": $qbittorrent_port },
    { "name": "useSsl", "value": false },
    { "name": "urlBase", "value": "" },
    { "name": "apiKey", "value": "$qbittorrent_key" },
    { "name": "username", "value": "" },
    { "name": "password", "value": "" },
    { "name": "tvCategory", "value": "tv" },
    { "name": "tvImportedCategory", "value": "" },
    { "name": "recentTvPriority", "value": 0 },
    { "name": "olderTvPriority", "value": 0 },
    { "name": "initialState", "value": 0 },
    { "name": "sequentialOrder", "value": false },
    { "name": "firstAndLast", "value": false },
    { "name": "contentLayout", "value": 0 },
    { "name": "addSeriesTags", "value": false }
  ]
}
EOF
    curl -fsS -X "$method" \
        -H "X-Api-Key: $sonarr_key" \
        -H "Content-Type: application/json" \
        --data-binary "@$payload" \
        "$target" >/dev/null
    rm -f "$payload"
    echo "$message"
}

register_radarr_download_client() {
    existing_id=$(curl -fsS -H "X-Api-Key: $radarr_key" "$radarr_url/api/v3/downloadclient" \
        | json_id_for_implementation QBittorrent)
    if [ -n "$existing_id" ]; then
        method=PUT
        target="$radarr_url/api/v3/downloadclient/$existing_id"
        id_field="\"id\": $existing_id,"
        message="updated qBittorrent in Radarr (category movies)"
    else
        method=POST
        target="$radarr_url/api/v3/downloadclient"
        id_field=
        message="registered qBittorrent as a Radarr download client (category movies)"
    fi
    payload=$(mktemp)
    cat >"$payload" <<EOF
{
  $id_field
  "enable": true,
  "protocol": "torrent",
  "priority": 1,
  "name": "qBittorrent",
  "implementation": "QBittorrent",
  "configContract": "QBittorrentSettings",
  "tags": [],
  "fields": [
    { "name": "host", "value": "$qbittorrent_host" },
    { "name": "port", "value": $qbittorrent_port },
    { "name": "useSsl", "value": false },
    { "name": "urlBase", "value": "" },
    { "name": "apiKey", "value": "$qbittorrent_key" },
    { "name": "username", "value": "" },
    { "name": "password", "value": "" },
    { "name": "movieCategory", "value": "movies" },
    { "name": "movieImportedCategory", "value": "" },
    { "name": "recentMoviePriority", "value": 0 },
    { "name": "olderMoviePriority", "value": 0 },
    { "name": "initialState", "value": 0 },
    { "name": "sequentialOrder", "value": false },
    { "name": "firstAndLast", "value": false },
    { "name": "contentLayout", "value": 0 }
  ]
}
EOF
    curl -fsS -X "$method" \
        -H "X-Api-Key: $radarr_key" \
        -H "Content-Type: application/json" \
        --data-binary "@$payload" \
        "$target" >/dev/null
    rm -f "$payload"
    echo "$message"
}

if [ -n "$sonarr_key" ] && wait_for "Sonarr's API" \
    curl -fsS -H "X-Api-Key: $sonarr_key" "$sonarr_url/api/v3/system/status"; then
    register_sonarr_application
    register_sonarr_download_client
else
    echo "skipping Sonarr wiring (no API key or API unreachable)" >&2
fi

if [ -n "$radarr_key" ] && wait_for "Radarr's API" \
    curl -fsS -H "X-Api-Key: $radarr_key" "$radarr_url/api/v3/system/status"; then
    register_radarr_application
    register_radarr_download_client
else
    echo "skipping Radarr wiring (no API key or API unreachable)" >&2
fi
