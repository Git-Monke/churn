// The app's first-launch intro (App/Churn/Intro.swift), on the web: warm
// light stirs like cream into coffee and settles, the letters of Churn rise
// into place, then the wordmark glides up into the page's header as the page
// comes in. About 5 seconds, once per visit (sessionStorage); a click or
// any key skips it. Add ?intro to the address to see it again.
(function () {
  // The inline script in the page's head decides, before anything is drawn,
  // whether the intro plays, so the page never flashes first.
  const root = document.documentElement;
  if (!root.classList.contains("intro-playing")) return;

  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // MARK: Building the overlay

  const overlay = document.createElement("div");
  overlay.className = "intro";
  overlay.setAttribute("aria-hidden", "true");
  const canvas = document.createElement("canvas");
  const mark = document.createElement("div");
  mark.className = "intro-mark";
  const word = document.createElement("div");
  word.className = "intro-word";
  const letters = [..."Churn"].map((ch) => {
    const span = document.createElement("span");
    span.textContent = ch;
    word.appendChild(span);
    return span;
  });
  const tagline = document.createElement("p");
  tagline.className = "intro-tagline";
  tagline.textContent = "for those who hate streaming apps, and love open source.";
  mark.append(word, tagline);
  overlay.append(canvas, mark);
  document.body.appendChild(overlay);

  // MARK: Springs and easing, as in SwiftUI

  // A critically damped spring (dampingFraction 1) settling from 0 to 1.
  const spring = (response) => (t) => {
    const w = (2 * Math.PI) / response;
    return 1 - (1 + w * t) * Math.exp(-w * t);
  };
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);

  // Animates a value toward a target over time; a later call takes over from
  // wherever the value is, so a skip never jumps.
  function animator(apply) {
    let value = 0, raf = 0;
    return {
      get value() { return value; },
      to(target, curve, seconds) {
        cancelAnimationFrame(raf);
        const from = value, start = performance.now();
        const frame = (now) => {
          const t = (now - start) / 1000;
          const k = t >= seconds ? 1 : curve(t);
          value = from + (target - from) * k;
          apply(value);
          if (t < seconds) raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
      },
    };
  }

  // MARK: The letters (Wordmark)

  const size = () => parseFloat(getComputedStyle(word).fontSize);
  // Once it heads for the header the letters take the header's spacing.
  let landing = false;
  const gathered = animator((g) => {
    const s = size();
    const apart = reduce ? 0 : 1 - g;
    word.style.gap = landing ? "0px" : `${-s * 0.02 + apart * s * 0.28}px`;
    letters.forEach((span, i) => {
      // Each letter starts a little after the one before it.
      const local = reduce ? g : Math.min(Math.max(g * 1.6 - i * 0.15, 0), 1);
      const away = reduce ? 0 : 1 - local;
      span.style.opacity = local;
      span.style.filter = away > 0.001 ? `blur(${away * s * 0.18}px)` : "none";
      span.style.transform = `translateY(${away * s * 0.35}px)`;
    });
  });
  gathered.to(0, () => 1, 0);

  // MARK: The stirred light (StirredBackdrop)

  const ctx = canvas.getContext("2d");
  const night = [17, 17, 17], roast = [41, 33, 26], amber = [158, 92, 41], peach = [255, 224, 194];
  const mix = (a, b, t) => { t = Math.min(Math.max(t, 0), 1); return a.map((v, i) => Math.round(v + (b[i] - v) * t)); };
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  let stirredAt = null, stopped = false;

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2) * 0.5; // soft light needs few pixels
    canvas.width = Math.ceil(innerWidth * dpr);
    canvas.height = Math.ceil(innerHeight * dpr);
  }
  resize();
  addEventListener("resize", resize);

  function glow(x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rgba(color, alpha));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  function draw(now) {
    if (stopped) return;
    const W = canvas.width, H = canvas.height, D = Math.hypot(W, H);
    const seconds = reduce ? 10 : stirredAt == null ? 0 : (now - stirredAt) / 1000;
    const p = reduce ? 1 : 1 - Math.exp(-seconds / 0.9);
    const bloom = reduce ? 1 : Math.min(seconds / 1.2, 1);

    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = rgba(night, 1);
    ctx.fillRect(0, 0, W, H);

    // A turn and a bit, slowing to a stop; the centre circles and the edge
    // midpoints are dragged along, so the light swirls.
    const angle = p * 2.4 * Math.PI;
    const radius = 0.14 * (1 - p) + 0.04;
    const cx = (0.5 + Math.cos(angle) * radius) * W, cy = (0.5 + Math.sin(angle) * radius) * H;
    const drag = 0.08 * Math.sin(p * Math.PI);
    const strength = bloom * (0.3 + 0.7 * (1 - p));
    const edge = (at) => { const f = Math.max(0, Math.cos(angle + Math.PI * 0.75 - at)); return mix(roast, amber, strength * f * f); };

    ctx.globalAlpha = bloom;
    glow((0.5 + drag) * W, 0, D * 0.45, edge(-Math.PI / 2), 1);
    glow(0, (0.5 - drag) * H, D * 0.45, edge(Math.PI), 1);
    glow(W, (0.5 + drag) * H, D * 0.45, edge(0), 1);
    glow((0.5 - drag) * W, H, D * 0.45, edge(Math.PI / 2), 1);
    glow(cx, cy, D * 0.38, mix(night, peach, bloom * (0.12 + 0.3 * (1 - p))), 1);
    ctx.globalAlpha = 1;

    // The first moment: a point of light that opens out and gives way to the swirl.
    if (!reduce && seconds < 1.8) {
      const t = Math.min(Math.max(seconds / 1.4, 0), 1);
      const opening = easeOut(t);
      const fade = seconds < 0.5 ? seconds / 0.5 : Math.max(0, 1 - (seconds - 0.5) / 1.3);
      const scale = W / innerWidth;
      ctx.globalCompositeOperation = "lighter";
      glow(W / 2, H / 2, (40 + opening * 760) * scale, peach, 0.6 * fade);
    }
    // Rest once it has settled; nothing moves after that.
    if (seconds < 6) requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);

  // MARK: The steps (IntroPlayer)

  const timers = [];
  const after = (seconds, fn) => { timers.push(setTimeout(fn, seconds * 1000)); };
  let finished = false;

  function riseTagline(duration) {
    tagline.style.transition = `opacity ${duration}s ease-out`;
    tagline.style.opacity = 1;
  }

  // The end: the wordmark glides into the header's "Churn", the light
  // fades, and the page rises in behind it.
  function finish(quick) {
    if (finished) return;
    finished = true;
    timers.forEach(clearTimeout);
    if (gathered.value < 1) gathered.to(1, quick ? easeOut : spring(0.9), quick ? 0.35 : 1.2);

    const target = document.querySelector(".brand-name");
    const from = word.getBoundingClientRect();
    const to = target ? target.getBoundingClientRect() : null;
    const glide = quick ? 0.45 : 0.9;
    if (to && !reduce) {
      // Where it lands: its letters at the header's spacing, centred where they are.
      const s = size();
      const naturalWidth = from.width - (word.children.length - 1) * parseFloat(word.style.gap);
      const scale = parseFloat(getComputedStyle(target).fontSize) / s;
      const dx = to.left - from.left - (from.width - naturalWidth) / 2;
      const dy = to.top - from.top;
      word.style.transformOrigin = "0 0";
      landing = true;
      word.style.transition = `transform ${glide}s cubic-bezier(.2,.8,.2,1), gap ${glide}s cubic-bezier(.2,.8,.2,1)`;
      word.style.gap = "0px";
      word.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    } else {
      word.style.transition = `opacity ${glide}s ease-out`;
      word.style.opacity = 0;
    }
    tagline.style.transition = "opacity .3s ease-out";
    tagline.style.opacity = 0;
    overlay.classList.add("leaving");
    root.classList.remove("intro-playing");
    root.classList.add("intro-reveal");
    setTimeout(() => {
      stopped = true;
      overlay.remove();
      removeEventListener("resize", resize);
      root.classList.add("intro-landed");
    }, (glide + 0.25) * 1000);
  }

  if (reduce) {
    after(0.3, () => gathered.to(1, (t) => t / 0.6, 0.6));
    after(1.0, () => riseTagline(0.6));
    after(3.6, () => finish(false));
  } else {
    stirredAt = performance.now();
    // glow 0.15s, letters at 0.7s, the tagline at 2.45s, then a beat to read
    // it (longer than the app, which goes on to its setup screen) before the glide.
    after(0.7, () => gathered.to(1, spring(1.15), 2.5));
    after(2.45, () => riseTagline(0.9));
    after(5.0, () => finish(false));
  }

  const skip = () => finish(true);
  overlay.addEventListener("click", skip);
  addEventListener("keydown", skip, { once: true });
})();
