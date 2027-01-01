/* churn website interactions — progressive enhancement on static HTML.
   Every demo runs locally on sample data; nothing contacts a server. */
(function () {
  "use strict";

  var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  /* Shared state across the two demos: when the simulated VPN tunnel drops,
     downloads in the hero preview pause (fail-closed) until it reconnects. */
  var vpnState = { tunnelUp: true };
  var subscribers = [];
  function onVpnChange(fn) {
    subscribers.push(fn);
  }
  function notifyVpn() {
    for (var i = 0; i < subscribers.length; i++) subscribers[i](vpnState.tunnelUp);
  }

  /* ------------------------------------------------------------------
     Mobile section menu (<details>)
     ------------------------------------------------------------------ */
  var navMenu = document.querySelector(".nav-menu");
  if (navMenu) {
    var summary = navMenu.querySelector("summary");
    navMenu.querySelectorAll("a").forEach(function (a) {
      a.addEventListener("click", function () {
        navMenu.open = false;
      });
    });
    document.addEventListener("click", function (e) {
      if (navMenu.open && !navMenu.contains(e.target)) navMenu.open = false;
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && navMenu.open) {
        navMenu.open = false;
        if (summary) summary.focus();
      }
    });
  }

  /* ------------------------------------------------------------------
     Copy-to-clipboard with non-secure-context fallback
     ------------------------------------------------------------------ */
  var copyLive = document.getElementById("copy-live");
  var copyTimers = new WeakMap();

  function legacyCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return legacyCopy(text); }
      );
    }
    return Promise.resolve(legacyCopy(text));
  }

  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    var labelSpan = btn.querySelector("span");
    var originalLabel = labelSpan ? labelSpan.textContent : "";
    btn.addEventListener("click", function () {
      var text = btn.getAttribute("data-copy");
      copyText(text).then(function (ok) {
        if (copyTimers.has(btn)) clearTimeout(copyTimers.get(btn));
        var use = btn.querySelector("use");
        if (ok) {
          btn.classList.add("is-copied");
          if (use) use.setAttribute("href", "#i-check");
          if (labelSpan) labelSpan.textContent = "Copied";
          if (copyLive) copyLive.textContent = "Copied to clipboard: " + text;
        } else {
          if (labelSpan) labelSpan.textContent = "Select & copy";
          if (copyLive) copyLive.textContent = "Copy failed. Select the command text to copy it.";
        }
        var timer = setTimeout(function () {
          btn.classList.remove("is-copied");
          if (use) use.setAttribute("href", "#i-copy");
          if (labelSpan) labelSpan.textContent = originalLabel;
          copyTimers.delete(btn);
        }, 1900);
        copyTimers.set(btn, timer);
      });
    });
  });

  /* ------------------------------------------------------------------
     Hero dashboard tabs (ARIA tablist with roving tabindex)
     ------------------------------------------------------------------ */
  var heroTabs = Array.prototype.slice.call(document.querySelectorAll("[data-hero-tab]"));
  var heroPanels = {
    search: document.getElementById("hero-panel-search"),
    library: document.getElementById("hero-panel-library"),
    player: document.getElementById("hero-panel-player"),
  };

  function activateHeroTab(name, focusTab) {
    heroTabs.forEach(function (tab) {
      var active = tab.getAttribute("data-hero-tab") === name;
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
      if (active && focusTab) tab.focus();
    });
    Object.keys(heroPanels).forEach(function (key) {
      var panel = heroPanels[key];
      if (panel) panel.hidden = key !== name;
    });
  }

  heroTabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () {
      activateHeroTab(tab.getAttribute("data-hero-tab"), false);
    });
    tab.addEventListener("keydown", function (e) {
      var next = null;
      if (e.key === "ArrowRight") next = heroTabs[(index + 1) % heroTabs.length];
      else if (e.key === "ArrowLeft") next = heroTabs[(index - 1 + heroTabs.length) % heroTabs.length];
      else if (e.key === "Home") next = heroTabs[0];
      else if (e.key === "End") next = heroTabs[heroTabs.length - 1];
      if (next) {
        e.preventDefault();
        activateHeroTab(next.getAttribute("data-hero-tab"), true);
      }
    });
  });

  /* ------------------------------------------------------------------
     Player preview
     ------------------------------------------------------------------ */
  var playerState = {
    title: "The Odyssey",
    sub: "1080p BluRay · H.264 / AAC",
    time: 42,
    duration: 8100,
    playing: true,
    quality: "max",
    baseMode: "direct",
  };

  var playerTitle = document.getElementById("player-title");
  var playerSub = document.getElementById("player-sub");
  var playerMode = document.getElementById("player-mode");
  var playerToggle = document.getElementById("player-toggle");
  var iconPause = playerToggle ? playerToggle.querySelector(".icon-pause") : null;
  var iconPlay = playerToggle ? playerToggle.querySelector(".icon-play") : null;
  var playerTime = document.getElementById("player-time");
  var playerSeek = document.getElementById("player-seek");
  var playerQuality = document.getElementById("player-quality");
  var skipIntroBtn = document.getElementById("skip-intro-btn");

  function formatTime(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    if (h > 0) return h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    return m + ":" + String(s).padStart(2, "0");
  }

  function updatePlayerUI() {
    if (!playerTitle) return;
    playerTitle.textContent = playerState.title;
    playerSub.textContent = playerState.sub;
    playerTime.textContent = formatTime(playerState.time);
    if (playerSeek && document.activeElement !== playerSeek) playerSeek.value = String(Math.round(playerState.time));

    var transcode = playerState.quality !== "max" || playerState.baseMode !== "direct";
    if (transcode) {
      playerMode.textContent =
        playerState.quality !== "max"
          ? "HLS transcode · " + playerState.quality
          : playerState.baseMode === "audio"
            ? "HLS · audio transcode"
            : "HLS · video transcode";
      playerMode.classList.add("is-transcode");
    } else {
      playerMode.textContent = "Direct play";
      playerMode.classList.remove("is-transcode");
    }

    if (iconPause && iconPlay) {
      iconPause.hidden = !playerState.playing;
      iconPlay.hidden = playerState.playing;
    }
    playerToggle.setAttribute("aria-label", playerState.playing ? "Pause playback" : "Play playback");

    if (skipIntroBtn) {
      skipIntroBtn.hidden = playerState.time >= 132 || playerState.time >= playerState.duration - 10;
    }
  }

  function playInPlayer(opts) {
    playerState.title = opts.title;
    playerState.sub = opts.sub || "1080p BluRay · H.264 / AAC";
    playerState.time = typeof opts.time === "number" ? opts.time : 0;
    playerState.baseMode = opts.mode || "direct";
    playerState.quality = "max";
    if (playerQuality) playerQuality.value = "max";
    playerState.playing = true;
    updatePlayerUI();
    activateHeroTab("player", false);
  }

  if (playerToggle) {
    playerToggle.addEventListener("click", function () {
      if (playerState.time >= playerState.duration) playerState.time = 0;
      playerState.playing = !playerState.playing;
      updatePlayerUI();
    });
  }
  if (playerSeek) {
    playerSeek.addEventListener("input", function () {
      playerState.time = Number(playerSeek.value);
      if (playerState.time >= playerState.duration) playerState.playing = false;
      updatePlayerUI();
    });
  }
  if (playerQuality) {
    playerQuality.addEventListener("change", function () {
      playerState.quality = playerQuality.value;
      updatePlayerUI();
    });
  }
  if (skipIntroBtn) {
    skipIntroBtn.addEventListener("click", function () {
      playerState.time = Math.max(playerState.time, 132);
      updatePlayerUI();
    });
  }

  setInterval(function () {
    if (playerState.playing) {
      playerState.time = Math.min(playerState.duration, playerState.time + 0.25);
      if (playerState.time >= playerState.duration) playerState.playing = false;
      updatePlayerUI();
    }
  }, 250);
  updatePlayerUI();

  /* ------------------------------------------------------------------
     Search filters + simulated downloads wired through Library & Player
     ------------------------------------------------------------------ */
  var searchInput = document.getElementById("hero-search-input");
  var qualityChips = Array.prototype.slice.call(document.querySelectorAll("[data-quality-filter]"));
  var releaseCards = Array.prototype.slice.call(document.querySelectorAll("#release-list .release"));
  var releaseEmpty = document.getElementById("release-empty");
  var indexerCount = document.getElementById("indexer-count");
  var currentQuality = "all";

  function applyReleaseFilter() {
    var q = (searchInput ? searchInput.value : "").trim().toLowerCase();
    var shown = 0;
    releaseCards.forEach(function (card) {
      var qMatch = !q || card.textContent.toLowerCase().indexOf(q) !== -1;
      var qualMatch = currentQuality === "all" || card.getAttribute("data-quality") === currentQuality;
      var visible = qMatch && qualMatch;
      card.hidden = !visible;
      if (visible) shown++;
    });
    if (releaseEmpty) releaseEmpty.hidden = shown !== 0;
    if (indexerCount) {
      indexerCount.textContent = q || currentQuality !== "all"
        ? shown + (shown === 1 ? " release" : " releases") + " shown"
        : "7 of 7 indexers finished";
    }
  }

  if (searchInput) searchInput.addEventListener("input", applyReleaseFilter);
  qualityChips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      currentQuality = chip.getAttribute("data-quality-filter");
      qualityChips.forEach(function (c) {
        var active = c === chip;
        c.classList.toggle("is-active", active);
        c.setAttribute("aria-pressed", active ? "true" : "false");
      });
      applyReleaseFilter();
    });
  });

  var dlList = document.getElementById("hero-dl-list");
  var libraryCount = document.getElementById("library-count");
  var banner = document.getElementById("hero-sim-banner");
  var bannerText = document.getElementById("hero-sim-text");
  var bannerAction = document.getElementById("hero-sim-action");
  var bannerMode = { type: "none", releaseId: null };

  var catalog = {};
  releaseCards.forEach(function (card) {
    var id = card.getAttribute("data-release-id");
    catalog[id] = {
      id: id,
      name: card.getAttribute("data-release-name"),
      title: card.getAttribute("data-title"),
      sub: card.getAttribute("data-sub"),
      quality: card.getAttribute("data-quality"),
      mode: card.getAttribute("data-mode"),
      card: card,
      btn: card.querySelector("[data-dl]"),
    };
    catalog[id].origAriaLabel = catalog[id].btn.getAttribute("aria-label");
  });

  /* key: download record */
  var downloads = {};

  function addDownloadRecord(id, name, opts) {
    var record = {
      id: id,
      name: name,
      title: (opts && opts.title) || name.split(" · ")[0],
      sub: (opts && opts.sub) || "",
      quality: (opts && opts.quality) || "2160p",
      mode: (opts && opts.mode) || "direct",
      progress: (opts && typeof opts.progress === "number") ? opts.progress : 0,
      rate: (opts && opts.rate) || 12,
      status: "downloading",
      userStarted: Boolean(opts && opts.userStarted),
      row: null,
    };
    downloads[id] = record;

    var li = document.createElement("li");
    li.className = "dl-item";
    li.setAttribute("data-dl-row", id);
    li.innerHTML =
      '<div class="dl-item-top"><strong></strong><span class="dl-pct">0%</span></div>' +
      '<div class="progress-track"><div class="progress-bar" style="width: 0%"></div></div>' +
      '<div class="dl-item-sub"><span class="dl-state">Downloading (simulated)</span><span class="dl-eta"></span></div>';
    li.querySelector("strong").textContent = name;
    record.row = li;
    record.pctEl = li.querySelector(".dl-pct");
    record.barEl = li.querySelector(".progress-bar");
    record.stateEl = li.querySelector(".dl-state");
    record.etaEl = li.querySelector(".dl-eta");

    if (dlList) {
      if (record.userStarted) dlList.insertBefore(li, dlList.firstChild);
      else dlList.appendChild(li);
    }
    renderDownload(record);
    return record;
  }

  /* Seed the pre-existing download row in static HTML so it is visible without JS. */
  (function seedPreloadDownload() {
    var existing = dlList ? dlList.querySelector('[data-dl-row="arrival-preload"]') : null;
    var rec = addDownloadRecord("arrival-preload", "Arrival · 2160p", {
      progress: 64,
      rate: 1.5,
      quality: "2160p",
      mode: "video",
      sub: "2160p WEB-DL · H.265 / EAC3",
      userStarted: false,
    });
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  })();

  function renderDownload(rec) {
    var pct = Math.round(rec.progress);
    if (rec.pctEl) rec.pctEl.textContent = rec.status === "ready" ? "100%" : pct + "%";
    if (rec.barEl) rec.barEl.style.width = (rec.status === "ready" ? 100 : rec.progress) + "%";
    if (rec.row) rec.row.classList.toggle("is-ready", rec.status === "ready");

    if (rec.status === "ready") {
      if (rec.stateEl) rec.stateEl.textContent = "Imported to Jellyfin library";
      if (rec.etaEl) rec.etaEl.textContent = "Ready to play";
    } else if (!vpnState.tunnelUp) {
      if (rec.stateEl) rec.stateEl.textContent = "Paused — VPN tunnel offline (fail-closed)";
      if (rec.etaEl) rec.etaEl.textContent = "No internet route";
    } else {
      var secondsLeft = Math.max(1, Math.ceil((100 - rec.progress) / rec.rate));
      if (rec.stateEl) rec.stateEl.textContent = "Downloading (simulated)";
      if (rec.etaEl) rec.etaEl.textContent = "Done in " + secondsLeft + "s";
    }

    renderCatalogButton(catalog[rec.id], rec);
  }

  function renderCatalogButton(entry, rec) {
    if (!entry || !entry.btn) return;
    var span = entry.btn.querySelector("span");
    var use = entry.btn.querySelector("use");
    var status = rec ? rec.status : "none";
    entry.card.classList.toggle("is-added", status !== "none");
    if (status === "ready") {
      entry.btn.className = "dl-btn is-done";
      if (span) span.textContent = "Play";
      if (use) use.setAttribute("href", "#i-play");
      entry.btn.setAttribute("aria-label", "Play " + entry.name + " in the preview player");
    } else if (status === "downloading") {
      entry.btn.className = "dl-btn is-busy";
      if (span) span.textContent = "In Library";
      if (use) use.setAttribute("href", "#i-arrow-right");
      entry.btn.setAttribute("aria-label", "View " + entry.name + " download progress in Library");
    } else {
      entry.btn.className = "dl-btn";
      if (span) span.textContent = "Download";
      if (use) use.setAttribute("href", "#i-download");
      entry.btn.setAttribute("aria-label", entry.origAriaLabel);
    }
  }

  function updateBanner() {
    if (!banner) return;
    var activeCount = 0;
    Object.keys(downloads).forEach(function (k) {
      if (downloads[k].status !== "ready") activeCount++;
    });
    if (libraryCount) {
      libraryCount.textContent = String(activeCount);
      libraryCount.hidden = activeCount === 0;
    }

    if (bannerMode.type === "started" || bannerMode.type === "progress") {
      var rec = downloads[bannerMode.releaseId];
      if (!rec) return;
      if (rec.status === "ready") {
        bannerMode = { type: "ready", releaseId: rec.id };
      } else {
        banner.classList.add("is-active");
        banner.classList.remove("is-done");
        bannerText.textContent = vpnState.tunnelUp
          ? "Sending " + rec.name + " through gluetun to qBittorrent · " + Math.round(rec.progress) + "%"
          : "VPN tunnel is down: " + rec.name + " has no internet route until gluetun reconnects.";
        if (bannerAction) {
          bannerAction.hidden = false;
          bannerAction.textContent = "View Library";
          bannerAction.setAttribute("data-action", "library");
        }
        return;
      }
    }

    if (bannerMode.type === "ready") {
      var readyRec = downloads[bannerMode.releaseId];
      banner.classList.add("is-done", "is-active");
      bannerText.textContent = readyRec.name + " imported to Jellyfin. Ready to watch.";
      if (bannerAction) {
        bannerAction.hidden = false;
        bannerAction.textContent = "Watch now";
        bannerAction.setAttribute("data-action", "play");
      }
    }
  }

  function setBannerDefault() {
    bannerMode = { type: "none", releaseId: null };
    if (!banner) return;
    banner.classList.remove("is-active", "is-done");
    bannerText.textContent = "Pick a release to send it straight to qBittorrent.";
    if (bannerAction) bannerAction.hidden = true;
  }

  Object.keys(catalog).forEach(function (id) {
    var entry = catalog[id];
    if (!entry.btn) return;
    entry.btn.addEventListener("click", function () {
      var rec = downloads[id];
      if (!rec) {
        rec = addDownloadRecord(id, entry.name, {
          title: entry.title,
          sub: entry.sub,
          quality: entry.quality,
          mode: entry.mode,
          userStarted: true,
          rate: 11,
        });
      }
      if (rec.status === "ready") {
        playInPlayer({ title: entry.title, sub: entry.sub, time: 42, mode: entry.mode });
      } else {
        bannerMode = { type: "started", releaseId: id };
        updateBanner();
        activateHeroTab("library", false);
      }
    });
  });

  if (bannerAction) {
    bannerAction.addEventListener("click", function () {
      var action = bannerAction.getAttribute("data-action");
      if (action === "library") {
        activateHeroTab("library", false);
      } else if (action === "play") {
        var rec = downloads[bannerMode.releaseId];
        if (rec) playInPlayer({ title: rec.title, sub: rec.sub, time: 42, mode: rec.mode });
      }
    });
  }

  document.querySelectorAll(".resume-btn[data-play-title]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      playInPlayer({
        title: btn.getAttribute("data-play-title"),
        sub: btn.getAttribute("data-play-sub"),
        time: Number(btn.getAttribute("data-play-time")) || 0,
        mode: btn.getAttribute("data-play-mode") || "direct",
      });
    });
  });

  setInterval(function () {
    var changed = false;
    Object.keys(downloads).forEach(function (k) {
      var rec = downloads[k];
      if (rec.status !== "ready" && vpnState.tunnelUp) {
        rec.progress = Math.min(100, rec.progress + rec.rate * 0.25);
        if (rec.progress >= 100) rec.status = "ready";
        changed = true;
      }
      if (rec.row) renderDownload(rec);
    });
    if (changed || Object.keys(downloads).length) updateBanner();
  }, 250);

  var resetBtn = document.getElementById("reset-demo");
  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      Object.keys(downloads).forEach(function (id) {
        var rec = downloads[id];
        if (rec.userStarted) {
          if (rec.row && rec.row.parentNode) rec.row.parentNode.removeChild(rec.row);
          delete downloads[id];
        }
      });
      Object.keys(catalog).forEach(function (id) {
        renderCatalogButton(catalog[id], downloads[id] || null);
      });
      var pre = downloads["arrival-preload"];
      if (pre) {
        pre.progress = 64;
        pre.status = "downloading";
        renderDownload(pre);
      }
      if (searchInput) searchInput.value = "The Odyssey";
      currentQuality = "all";
      qualityChips.forEach(function (c) {
        var active = c.getAttribute("data-quality-filter") === "all";
        c.classList.toggle("is-active", active);
        c.setAttribute("aria-pressed", active ? "true" : "false");
      });
      applyReleaseFilter();
      playerState.title = "The Odyssey";
      playerState.sub = "1080p BluRay · H.264 / AAC";
      playerState.time = 42;
      playerState.baseMode = "direct";
      playerState.quality = "max";
      playerState.playing = true;
      if (playerQuality) playerQuality.value = "max";
      updatePlayerUI();
      setBannerDefault();
      updateBanner();
      activateHeroTab("search", false);
    });
  }

  /* ------------------------------------------------------------------
     VPN isolation demo
     ------------------------------------------------------------------ */
  var PROVIDERS = {
    mullvad: { proto: "WireGuard", ip: "203.0.113.24", loc: "Netherlands" },
    ivpn: { proto: "WireGuard", ip: "203.0.113.58", loc: "Switzerland" },
    protonvpn: { proto: "WireGuard", ip: "198.51.100.42", loc: "Sweden" },
    nordvpn: { proto: "WireGuard", ip: "198.51.100.119", loc: "United States" },
    surfshark: { proto: "WireGuard", ip: "192.0.2.77", loc: "Canada" },
    pia: { proto: "OpenVPN", ip: "192.0.2.163", loc: "Germany" },
  };

  var providerSelect = document.getElementById("vpn-provider");
  var vpnProto = document.getElementById("vpn-proto");
  var vpnIp = document.getElementById("vpn-ip");
  var vpnLoc = document.getElementById("vpn-loc");
  var vpnToggleBtn = document.getElementById("vpn-toggle-btn");
  var vpnTestBtn = document.getElementById("vpn-test-btn");
  var vpnStatusPill = document.getElementById("vpn-status-pill");
  var vpnCallout = document.getElementById("vpn-callout");
  var vpnTopology = document.getElementById("vpn-topology");
  var tunnelLink = document.getElementById("tunnel-link");
  var tunnelCaption = document.getElementById("tunnel-link-caption");
  var gluetunPill = document.getElementById("topo-gluetun-pill");
  var appStates = Array.prototype.slice.call(document.querySelectorAll("[data-app-state]"));
  var appVpnPill = document.getElementById("app-vpn-pill");
  var sweepTrack = document.getElementById("test-sweep-track");
  var checkRows = Array.prototype.slice.call(document.querySelectorAll("#vpn-checks .check-row"));

  var testRunId = 0;
  var isTesting = false;

  function currentProvider() {
    return PROVIDERS[providerSelect ? providerSelect.value : "mullvad"] || PROVIDERS.mullvad;
  }

  function setRowState(row, key, state, detail, badgeText) {
    var iconBox = row.querySelector(".check-icon");
    var detailEl = row.querySelector(".check-detail");
    var badgeEl = row.querySelector(".check-badge");
    var iconId = state === "pass" ? "#i-check" : state === "fail" ? "#i-x" : "#i-lock";
    iconBox.className = "check-icon is-" + state;
    iconBox.innerHTML = '<svg class="icon" aria-hidden="true"><use href="' + iconId + '" /></svg>';
    badgeEl.className = "check-badge is-" + state;
    badgeEl.textContent = badgeText;
    if (detail) detailEl.textContent = detail;
    row.setAttribute("data-state", key + ":" + state);
  }

  function settledResults() {
    var p = currentProvider();
    if (vpnState.tunnelUp) {
      return [
        { state: "pass", detail: "Gluetun reports the tunnel up", badge: "Pass" },
        { state: "pass", detail: "Exit " + p.ip + " (sample) · " + p.loc, badge: "Pass" },
        { state: "pass", detail: "Kill switch prevents non-VPN internet traffic", badge: "Pass" },
        { state: "pass", detail: "Static resolv.conf: only nameserver 127.0.0.1", badge: "Pass" },
        { state: "pass", detail: "No un-tunnelled IPv6 route exists", badge: "Pass" },
        { state: "pass", detail: "qBittorrent, Prowlarr, FlareSolverr on loopback only", badge: "Pass" },
      ];
    }
    return [
      { state: "fail", detail: "Tunnel offline — simulated drop", badge: "Offline" },
      { state: "block", detail: "No route out: traffic cannot leak to your ISP", badge: "Blocked" },
      { state: "pass", detail: "Kill switch STILL blocks eth0 (fail closed)", badge: "Pass" },
      { state: "pass", detail: "DNS still locked to 127.0.0.1 (no router fallback)", badge: "Pass" },
      { state: "pass", detail: "IPv6 remains disabled in the namespace", badge: "Pass" },
      { state: "pass", detail: "Apps still have no network interface of their own", badge: "Pass" },
    ];
  }

  function applySettledResults() {
    var results = settledResults();
    checkRows.forEach(function (row, i) {
      setRowState(row, "settled", results[i].state, results[i].detail, results[i].badge);
    });
  }

  function updateVpnChrome() {
    var up = vpnState.tunnelUp;
    var p = currentProvider();

    if (providerSelect && vpnProto && vpnIp && vpnLoc) {
      vpnProto.textContent = p.proto;
      vpnIp.textContent = up ? p.ip : "No route";
      vpnLoc.textContent = up ? p.loc : "Offline";
    }

    if (vpnTopology) vpnTopology.classList.toggle("is-down", !up);
    if (tunnelLink) tunnelLink.classList.toggle("is-down", !up);
    if (tunnelCaption) tunnelCaption.textContent = up ? p.proto : "tunnel down";
    if (gluetunPill) gluetunPill.textContent = up ? "Tunnel up" : "Tunnel down";
    appStates.forEach(function (el) {
      el.textContent = up ? "Using VPN route" : "No route · kill switch holds";
    });

    if (appVpnPill) {
      appVpnPill.classList.toggle("is-down", !up);
      var span = appVpnPill.querySelector("span");
      if (span) span.textContent = up ? "VPN on" : "VPN offline";
    }

    if (vpnToggleBtn) {
      vpnToggleBtn.setAttribute("aria-pressed", up ? "false" : "true");
      vpnToggleBtn.textContent = up ? "Simulate tunnel drop" : "Reconnect tunnel";
    }

    if (vpnStatusPill) {
      vpnStatusPill.className = up ? "status-pill ok" : "status-pill warn";
      vpnStatusPill.textContent = up ? "Protected" : "Fail-closed active";
    }

    if (vpnCallout) {
      vpnCallout.classList.toggle("is-down", !up);
      if (up) {
        vpnCallout.innerHTML =
          "<strong>Fail closed by default.</strong> Torrent apps only reach the internet through gluetun — never your ISP connection.";
      } else {
        vpnCallout.innerHTML =
          "<strong>Tunnel down — zero internet for torrent apps.</strong> The kill switch still blocks <code>eth0</code>. Jellyfin and the dashboard stay reachable, and downloads pause.";
      }
    }
  }

  function resetTestButton() {
    isTesting = false;
    if (vpnTestBtn) {
      vpnTestBtn.disabled = false;
      vpnTestBtn.textContent = "Run leak test";
    }
    if (sweepTrack) sweepTrack.classList.remove("is-running");
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function runLeakTest() {
    var myRun = ++testRunId;
    isTesting = true;
    if (vpnTestBtn) {
      vpnTestBtn.disabled = true;
      vpnTestBtn.textContent = "Testing…";
    }
    if (sweepTrack) sweepTrack.classList.add("is-running");

    var results = settledResults();
    checkRows.forEach(function (row) {
      setRowState(row, "running", "running", "Querying gluetun namespace…", "Checking");
    });

    var stepDelay = reducedMotion.matches ? 20 : 250;
    var chain = Promise.resolve();
    results.forEach(function (res, i) {
      chain = chain.then(function () {
        return delay(stepDelay).then(function () {
          if (myRun !== testRunId) return;
          setRowState(checkRows[i], "tested", res.state, res.detail, res.badge);
          if (i === results.length - 1) resetTestButton();
        });
      });
    });
  }

  if (vpnTestBtn) vpnTestBtn.addEventListener("click", runLeakTest);
  if (providerSelect) {
    providerSelect.addEventListener("change", function () {
      testRunId++;
      resetTestButton();
      updateVpnChrome();
      applySettledResults();
    });
  }
  if (vpnToggleBtn) {
    vpnToggleBtn.addEventListener("click", function () {
      testRunId++;
      resetTestButton();
      vpnState.tunnelUp = !vpnState.tunnelUp;
      updateVpnChrome();
      applySettledResults();
      notifyVpn();
    });
  }
  onVpnChange(function () {
    /* Force banner and library rows to reflect paused/resumed downloads immediately. */
    Object.keys(downloads).forEach(function (k) {
      if (downloads[k].row) renderDownload(downloads[k]);
    });
  });

  updateVpnChrome();
  applySettledResults();
})();
