(function () {
  var params = new URLSearchParams(window.location.search);
  var query = params.get("display");
  var stored = null;
  try {
    stored = window.sessionStorage.getItem("churn-display");
  } catch (error) {}
  var forced = query === "fire" || query === "web" ? query : null;
  if (forced) {
    try {
      window.sessionStorage.setItem("churn-display", forced);
    } catch (error) {}
  } else if (stored === "fire" || stored === "web") {
    forced = stored;
  }
  var ua = navigator.userAgent || "";
  var silk = /Silk\//.test(ua);
  var aft = /\bAFT[A-Za-z0-9]+\b/.test(ua);
  var kf = /\bKF[A-Za-z0-9]+\b/.test(ua);
  var fireTv;
  if (forced === "fire") {
    fireTv = true;
  } else if (forced === "web") {
    fireTv = false;
  } else if (silk && aft) {
    fireTv = true;
  } else if (silk && !kf) {
    fireTv =
      window.innerWidth > window.innerHeight &&
      window.innerWidth <= 1100 &&
      window.innerHeight <= 700 &&
      (navigator.maxTouchPoints || 0) === 0;
  } else {
    fireTv = false;
  }
  document.documentElement.toggleAttribute("data-fire-tv", fireTv);
  if (fireTv) {
    var targetWidth = 1280;
    var requestedWidth = Number(params.get("tvwidth"));
    if (requestedWidth >= 1200 && requestedWidth <= 4096) {
      targetWidth = requestedWidth;
    }
    var viewportWidth = window.innerWidth || 0;
    var scale = viewportWidth > 0 ? Math.min(1, viewportWidth / targetWidth) : 1;
    document.documentElement.style.setProperty("--fire-scale", String(scale));
  }
})();
