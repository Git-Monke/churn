---
name: churn website
description: Single-page official website for churn in the pinned Churn Home coffee-and-peach world.
colors:
  ground: "#14110f"
  surface-alt: "#1d1916"
  panel: "#1b1714"
  card: "#241f1b"
  peach: "#ffe0c2"
  peach-bright: "#fff0e0"
  ink-on-peach: "#161210"
  ink: "#f4ece4"
  muted: "#b3a79c"
  sage: "#9cc5a0"
  amber: "#e8be82"
  terra: "#f0957f"
  hairline: "rgba(255, 224, 194, 0.12)"
  hairline-strong: "rgba(255, 224, 194, 0.22)"
  surface-tint: "rgba(255, 255, 255, 0.07)"
  surface-tint-hover: "rgba(255, 255, 255, 0.13)"
  panel-tint: "rgba(255, 255, 255, 0.04)"
  inset-deep: "rgba(0, 0, 0, 0.3)"
  sage-bg: "rgba(142, 194, 148, 0.13)"
  amber-bg: "rgba(232, 190, 130, 0.13)"
  terra-bg: "rgba(240, 149, 127, 0.14)"
  peach-tint: "rgba(255, 224, 194, 0.15)"
  peach-tint-strong: "rgba(255, 224, 194, 0.16)"
typography:
  display:
    fontFamily: 'ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    fontSize: "clamp(38px, 4.6vw, 56px)"
    fontWeight: 800
    lineHeight: 1.04
    letterSpacing: "-0.025em"
  headline:
    fontFamily: 'ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    fontSize: "clamp(28px, 3.6vw, 40px)"
    fontWeight: 800
    lineHeight: 1.12
    letterSpacing: "-0.02em"
  title:
    fontFamily: 'ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    fontSize: "20px"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
    fontSize: "17px"
    fontWeight: 400
    lineHeight: 1.55
  lede:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
    fontSize: "clamp(16.5px, 1.5vw, 18.5px)"
    fontWeight: 400
    lineHeight: 1.6
  label-mono:
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  xs: "5px"
  icon: "7px"
  sm: "8px"
  control: "10px"
  md: "11px"
  bar: "12px"
  box: "13px"
  inner: "14px"
  card: "18px"
  stage: "20px"
  pill: "999px"
spacing:
  xs: "8px"
  sm: "12px"
  md: "18px"
  lg: "26px"
  xl: "40px"
  section: "clamp(64px, 8.5vw, 108px)"
components:
  button-primary:
    backgroundColor: "{colors.peach}"
    textColor: "{colors.ink-on-peach}"
    rounded: "{rounded.pill}"
    padding: "12px 22px"
  button-primary-hover:
    backgroundColor: "{colors.peach-bright}"
    textColor: "{colors.ink-on-peach}"
  button-secondary:
    backgroundColor: "rgba(255, 255, 255, 0.07)"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "12px 22px"
  chip-filter:
    backgroundColor: "transparent"
    textColor: "{colors.muted}"
    rounded: "{rounded.pill}"
    padding: "4px 10px"
  chip-filter-active:
    backgroundColor: "rgba(255, 224, 194, 0.16)"
    textColor: "{colors.peach}"
  status-tag:
    backgroundColor: "rgba(142, 194, 148, 0.13)"
    textColor: "{colors.sage}"
    rounded: "{rounded.pill}"
    padding: "2px 7px"
  input-field:
    backgroundColor: "rgba(255, 255, 255, 0.04)"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "9px 12px"
  card-feature:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "26px"
  card-panel:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "18px"
  nav-bar:
    backgroundColor: "rgba(20, 17, 15, 0.76)"
    textColor: "{colors.peach}"
    padding: "13px clamp(20px, 5vw, 64px)"
---

# Design System: churn website

## Overview
**Creative North Star: "The Espresso Control Room"**

The website for churn borrows the material world of malpern/churn-tvos's Churn Home site: espresso-dark ground warmed by a radial peach cast, coffee-bean card surfaces, hairline peach borders, and cream-peach type. It is the palette of poured coffee and roasted beans — warm, quiet, and tactile — paired with the visual discipline of a machine-room instrument panel.

The page persuades by running the product's logic in miniature rather than making claims about it. In place of screenshots or abstract security badges, the hero hosts a working single-window dashboard preview (Search, Library, Player) and the security section hosts a container topology with a live fail-closed tunnel-drop simulation and leak test. Every demonstration runs on labeled sample data, authored artwork, and inline SVG diagrams.

Visual ambition concentrates in the first five seconds — a canvas swirl of cream light into dark roast, letters rising and sharpening into the Churn wordmark, then the wordmark spring-gliding into the sticky header — and in the precision of the interactive specimens below it. Marketing chrome stays out of the way: no eyebrow labels above headings, no glyph-font symbols, no borrowed movie posters, no purple-blue SaaS gradients, and no invented store badges or customer logos.

**Key Characteristics:**
- Espresso ground (#14110f) and coffee card surfaces (#241f1b, #1b1714) separated by peach hairlines (rgba(255,224,194,0.12)), not heavy elevation
- One brand accent (peach #ffe0c2) with sage (#9cc5a0), amber (#e8be82), and terracotta (#f0957f) reserved for status and security states
- Rounded-sans bold display type (ui-rounded stack, 800 weight, tight tracking) over clean system sans prose and monospace technical values
- Capsule buttons (999px radius), 18px card corners, 11–12px inner control corners, and 2px peach focus outlines
- Working HTML/CSS/SVG product specimens labeled as sample data, driven by real ARIA patterns and keyboard controls

## Colors
Warm coffee neutrals form a single dark family; peach cream supplies brand accent and primary ink, with desaturated earth-tone status hues for security and playback signals.
### Primary
- **Roasted Peach** (#ffe0c2): brand wordmark, links, primary button fill, active tab underline, status heading accents, focus outlines, and inline code highlights on dark surfaces.
- **Pale Cream Hover** (#fff0e0): hover state of the primary peach button only.
- **Coffee Ink on Peach** (#161210): text color placed directly on peach-filled primary buttons (high-contrast dark on cream).
### Tertiary (semantic status)
- **Sage** (#9cc5a0 on rgba(142,194,148,0.13)): protected VPN state, `Pass` checks, "Plays directly" badges, and active tunnel indicators.
- **Amber** (#e8be82 on rgba(232,190,130,0.13)): codec-conversion badges ("Converts video (AV1)", "Converts audio (DTS)") and transient warnings.
- **Terracotta** (#f0957f on rgba(240,149,127,0.14)): tunnel-down state, blocked `eth0` badge, failed checks, and fail-closed callouts — signaling that protection held and traffic stopped, never alarmist full-panel fills.
### Neutral
- **Espresso Ground** (#14110f): page background, overlaid on a 1200×600px radial peach glow at 10% opacity at `70% -10%` (fades out by 60%).
- **Deep Roast Alt** (#1d1916) and **Panel Roast** (#1b1714): secondary surfaces and nested instrument panels (`.browser`, `.topo`, `.vpn-console`); full-bleed security band uses a slightly lifted dark roast tint with hairline top/bottom dividers.
- **Card Roast** (#241f1b): feature, platform, and install side cards.
- **Warm Cream Text** (#f4ece4): body and heading copy; **Warm Grey Muted** (#b3a79c): secondary prose, lede copy, metadata, and nav links (exceeds 7:1 contrast on `#241f1b`).
- **Peach Hairlines** (rgba(255,224,194,0.12) normal, rgba(255,224,194,0.22) strong): 1px borders on cards, inputs, pills, and dividers.
- **Intro Coffee Light** (canvas-only in `intro.js`): night `[17,17,17]` (#111111), roast `[41,33,26]` (#29211a), amber `[158,92,41]` (#9e5c29), peach `[255,224,194]` (#ffe0c2) blended in soft radial fields.

**Named Rules**
**The One Accent Rule.** Peach (#ffe0c2) is the only brand accent; sage (#9cc5a0), amber (#e8be82), and terracotta (#f0957f) appear strictly as semantic pass, warning/conversion, and fail-closed signals, never as decorative section colors.

## Typography
**Display / Heading Font:** ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif (`--font-round`)
**Body Font:** -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif (`--font-sans`)
**Mono Font:** ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace (`--font-mono`)

System font stacks only — no webfont downloads, so first paint and the intro canvas sequence never block on font files. Display headings use tight negative tracking and `text-wrap: balance`; body copy uses `text-wrap: pretty` and never drops below 12px anywhere on the page (including pills, timecodes, and tags).

### Hierarchy
- **Display** (800 weight, clamp(38px, 4.6vw, 56px), line-height 1.04, tracking -0.025em, drops to 34px below 560px): hero `h1` ("One frontend for your media stack."), left-aligned and tight.
- **Intro Wordmark** (800 weight, clamp(64px, 11vw, 120px), line-height 1, tracking -0.01em, `--font-round`, peach): transient `.intro-word` glyphs in the intro overlay; `.brand-name` in the nav uses 20px, 800 weight, tracking -0.01em, line-height 1 so `intro.js` can scale and translate the overlay wordmark into the exact nav box.
- **Headline** (800 weight, clamp(28px, 3.6vw, 40px), line-height 1.12, tracking -0.02em): section `h2` headings, directly at the top of each section with no eyebrow label above them.
- **Title** (800 weight, 20px, line-height 1.25, tracking -0.01em): feature card `h3` titles paired with an inline 22px stroke SVG icon; platform card titles use 19px and side-block titles 19–20px.
- **Lede** (400 weight, clamp(16.5px, 1.5vw, 18.5px), line-height 1.6, muted `#b3a79c`, max-width 62ch): section introductions; hero lede uses clamp(16.5px, 1.35vw, 19px) with max-width 38em.
- **Body** (400 weight, 17px, line-height 1.55, `#f4ece4`): base page text; card body copy steps down to 15.5px/1.62 muted and credits/fine print to 13.5px/1.65 muted.
- **Label / Mono** (400–600 weight, 12px, line-height 1.5, `--font-mono` for code, paths, IP addresses, ETAs and metadata; sans 600 for pills and chips): inline code inside prose is set at `0.88em` in peach-dim or muted text.

**Named Rules**
**The Two Voices Rule.** Rounded-sans 800-weight type carries headings and brand marks, system sans carries prose, and monospace is reserved for commands, file paths, config values, and measurements — never for headlines or marketing ledes.

## Layout
Single-page vertical flow with a 1160px centered content column: `.hero`, `.section`, and `.band-inner` all share `max-width: 1160px; margin: 0 auto; padding-left: clamp(20px, 5vw, 48px); padding-right: clamp(20px, 5vw, 48px);`. The sticky header spans full viewport width with `padding: 13px clamp(20px, 5vw, 64px)` and translucent espresso fill `rgba(20,17,15,0.76)` plus `backdrop-filter: saturate(160%) blur(16px)`. Sections anchor with `scroll-margin-top: 84px` and `html` uses `scroll-padding-top: 84px` so headings clear the sticky bar.

Order is fixed by the user's brief: sticky header → two-column hero (copy + live dashboard preview) → `#features` one-frontend chapter (3 short cards with inline specimens) → `#security` VPN isolation band (`.band` full-bleed tint containing `.band-inner`) → `#install` trivial-installation chapter (terminal card + 3 stacked side blocks + 3-column meta strip) → `#platforms` 3×2 client grid + server host strip → footer credits (3 columns + bottom license bar).

- **Hero grid:** `minmax(0, 0.94fr) minmax(0, 1.06fr)` columns with `clamp(32px, 4.6vw, 56px)` gap and `align-items: center`, vertical padding `clamp(40px, 6vw, 74px)` top and `clamp(64px, 8vw, 96px)` bottom; `.hero-text` max-width 680px.
- **Grids and gaps:** feature cards `repeat(3, minmax(0, 1fr))` with 18px gap; platform grid `repeat(3, minmax(0, 1fr))` with 18px gap; VPN demo 2 columns (`minmax(0, 1fr)` each, 24px gap) with `.vpn-facts` as a 2×2 grid (`26px 48px` gap); install grid 2 columns (wider terminal left, side blocks right with 18px gaps); credits 3 columns.
- **Spacing rhythm:** card padding 26px (feature cards), 24px (platform/host cards), 18px (instrument panels); internal list rows separated by 1px `border-bottom` dividers (`padding: 12px 2px` on release rows) rather than nested boxes; vertical section padding `clamp(64px, 8.5vw, 108px)` top and bottom.
- **Breakpoints (all `max-width`):** `1080px` (`.vpn-facts` 2 columns, `.vpn-demo` single column, feature card internal 2-column split); `960px` (hero stacks to 1 column with `.stage` max-width 680px centered, install grid 1 column, platform grid 2 columns, credits 2 columns); `820px` (`.nav-links` hide and `<details class="nav-menu">` takes over, `.nav-github` collapses to its icon); `640px` (feature cards switch from the 1080px internal grid split back to single-column flex, `.platform-grid`, `.credits-grid`, `.host-strip`, `.ns-apps`, `.vpn-facts`, and `.library-grid` go to 1 column, `.console-btns .button` goes full width); `560px` (hero `h1` 34px, tighter paddings); `380px` (narrowest phone rules so 320px viewports never overflow horizontally).

## Elevation & Depth
Depth comes almost entirely from warm tonal steps (`#14110f` ground → `#1d1916` / `#1b1714` panels → `#241f1b` cards) and peach hairline borders, not from drop shadows. Only two elements cast shadows outside the intro overlay:
- **Browser stage shadow:** `0 32px 72px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(0, 0, 0, 0.45)` on `.browser` — lifts the interactive dashboard window off the page as the hero's single focal object.
- **Menu popover shadow:** `0 18px 40px rgba(0, 0, 0, 0.5)` on `.nav-menu-panel` — separates the floating mobile menu panel from scrolled content beneath it.

### Shadow Vocabulary
- `0 32px 72px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(0, 0, 0, 0.45)` — hero `.browser` window only.
- `0 18px 40px rgba(0, 0, 0, 0.5)` — `.nav-menu-panel` popover only.

Inside cards, hierarchy is built with hairline dividers (`border-top` or `border-bottom` in `rgba(255,224,194,0.12)`), left vertical hairlines between sibling metrics, and spacing — never by nesting bordered rounded boxes inside other cards. Status emphasis inside a container changes a divider color or text color rather than adding a filled alert box.

**Named Rules**
**The Flat Surface, Deep Stage Rule.** Cards and sections sit flat on tonal separation and hairline borders with no drop shadows; only the hero browser window and the floating mobile menu panel cast ambient black shadows.

## Shapes
Soft rounded geometry with an explicit scale documented in frontmatter `rounded` (`xs` 5px, `icon` 7px, `sm` 8px, `control` 10px, `md` 11px, `bar` 12px, `box` 13px, `inner` 14px, `card` 18px, `stage` 20px, `pill` 999px):
- **Cards and large surfaces (`card` 18px, `--radius`):** feature cards, platform cards, install terminal and side blocks. The hero `.browser` window uses `stage` (20px) for its outer bezel and `inner` (14px) for `.quick-install`. Borders are 1px solid `rgba(255,224,194,0.12)` (`hairline-strong`, `0.22` alpha on interactive instrument panels).
- **Controls and inner rows (`control` 10px, `md` 11px, `bar` 12px, `box` 13px):** selects (10px), term lines and command chips (11px), search input and inner panels (12px), inner group frames (13px); `.quick-install` uses 14px. Lists inside cards are flat with square corners and hairline separators.
- **Small badges and icon chips (`xs` 5px, `icon` 7px, `sm` 8px):** quality tier tags (`5px`), app icon tiles (`7px`), and compact platform tags (`8px`).
- **Capsule pills (`pill` 999px):** primary/secondary buttons, nav GitHub pill, filter chips, quality and status tags. Buttons never become square; small buttons use `padding: 9px 14px` at 13px text.
- **Namespace boundary (`.ns-box`):** drawn with a 2px peach top rule (`rgba(255,224,194,0.38)`) and square corners so the container network namespace reads as an architectural boundary rather than another nested card.
- **Clipping and overflow:** `.browser` and `.player-frame` clip inner content (`overflow: hidden`) with border-radius matching the outer bezel; `main` uses `overflow-x: clip` and layouts never scroll horizontally down to 320px viewport width.

## Components
### Buttons
Pill capsules (999px radius, `padding: 12px 22px`, 15.5px 600-weight text, `gap: 9px` for an inline 18px SVG icon). Primary (`.button.primary`) uses peach fill `#ffe0c2` with `#161210` text and transparent border; hover lightens to `#fff0e0`; active scales to `0.98`. Secondary (`.button`) uses `rgba(255,255,255,0.07)` fill, 1px strong peach hairline, and `--text` label; hover lifts fill to `rgba(255,255,255,0.13)`. Disabled buttons drop to `opacity: 0.55` with `transform: none`. Every button has a 2px peach `:focus-visible` outline with 3px offset.

### Copy Buttons and Command Chips
Compact pill buttons (`.copy-btn`, `padding: 6px 11px`, 12px text) sit at the right edge of `.quick-install` (`padding: 9px 10px 9px 14px`) or `.cmd-chip` (`padding: 8px 9px 8px 13px`) command bars with dark inset backgrounds (`rgba(0,0,0,0.3)` or `#0e0b09`) and hairline borders. Long commands wrap at `<wbr>` path boundaries without altering `data-copy` or text content. Clicking writes to the clipboard (with textarea fallback for non-secure contexts), swaps the label to `Copied` with a check SVG, and announces via `aria-live="polite"`.

### Chips and Status Tags
Filter chips (`.chip`, `padding: 4px 10px`, 12px 600-weight) are transparent capsules with hairline borders and muted text; hover turns text warm cream; active state (`aria-pressed="true"` / `.is-active`) uses peach 16% fill, 32% border, and peach text. Status tags (`.pill`, `padding: 2px 7px`, 12px) carry semantic color roles — sage for `Plays directly` and `Pass`, amber for `Converts …`, peach 15% tint for `Best match`, neutral 7% white tint for quality tier tags (`1080p`, `2160p`).

### Cards and Flat Lists
Feature cards (`.feature-card`, 18px radius, `#241f1b`, 26px padding, flex column) are deliberately terse: an icon+`h3` header row, one short 15.5px problem-focused paragraph, and a compact specimen region separated by a 1px top hairline (never a nested rounded box). Inside the hero browser preview, release rows (`.release`) are hairline-divided horizontal rows (`padding: 12px 2px`) with title+badges on top, mono metadata below, and a right-aligned capsule `Download` action. Platform cards (`.platform-card`, 24px padding) follow the same flat discipline and close with a bottom hairline footer (`margin-top: auto`) pairing mono platform notes with a text link.

### Inputs and Selects
Search box (`.search-row`) is a 12px-radius flex bar with `rgba(255,255,255,0.04)` fill, hairline border, leading search icon, transparent `<input type="search">`, and a mono source label (`Prowlarr`). The VPN provider `<select>` and player quality `<select>` are native select elements styled with `var(--card)` background, strong hairline border, 8–10px radius, and 12–13px text — native popups, keyboard operability, and accessible labels preserved.

### Navigation
Sticky top bar (`.nav`) with `icon.png` (28px, rounded) beside text `.brand-name` (`Churn`, 20px peach 800-weight) on the left, muted section links (`14.5px`, hover peach) in the center, and a `.nav-github` capsule on the right (1px hairline, GitHub SVG icon). At `max-width: 820px` the inline links hide, `.nav-github` collapses to its icon, and `<details class="nav-menu">` opens a rounded popover panel (`.nav-menu-panel`); choosing a link, pressing Escape, or clicking outside closes it.

### Signature Components: Dashboard Preview and VPN Topology
- **Hero `.browser`:** a 20px-radius browser window with three window dots, a mono address pill (`media.local:4000` with lock SVG), a profile badge, and an ARIA tablist (`Search`, `Library`, `Player`) supporting Left/Right/Home/End keys with roving `tabindex`. The Search tab runs quality filter chips, text search over sample releases, Download buttons that add live progress to the Library tab and turn into Play buttons on completion, and a status banner offering `Watch now`. The Player tab draws an authored desert-dusk SVG backdrop, play/pause, range seek, `Skip intro`, quality select (`Max` direct play vs `720p` HLS transcode badge), and timecodes. A footer strip marks `Sample data · simulated in your browser` and offers `Reset preview`.
- **VPN Topology and Services · VPN Console:** left panel draws Internet → Gluetun tunnel link (animated packet dots while up, terracotta dashed line and `tunnel down` caption when dropped) alongside a permanently blocked dashed `eth0` line with a terracotta badge. Below, Gluetun's namespace box holds `qBittorrent`, `Prowlarr`, `FlareSolverr` separated by hairlines, plus sidecar tags (`qbit-watch`, `vpn-check`, `vpn-status · loopback only`); `qbittorrent-init` sits apart at `network_mode: "none"`, and the separate `server` stack shows `Jellyfin`, `Sonarr`, `Radarr`, `churn dashboard` on normal LAN. Right panel recreates Services → VPN with provider select (WireGuard default; OpenVPN for Private Internet Access), `Simulate tunnel drop` and `Run leak test` buttons, a one-shot progress sweep, and 6 live check rows ending in `Pass` / `Fail` / `Blocked` badges with an `aria-live` callout explaining fail-closed behavior.

### Assets and Provenance
Three raster files ship in `site/assets/`; every one is documented in `site/README.md` and referenced with relative URLs:
- `site/assets/icon.png` (512×512) and `site/assets/favicon.png` (64×64): the Churn "C" mark shared with `clients/apple` AppIcon and `malpern/churn-tvos/site/assets/` (MIT, by `malpern` / Churn Home lineage).
- `site/assets/og.png` (1200×630): authored OpenGraph card rendered locally in headless Chromium from HTML/CSS using this palette, official tagline, and `icon.png` — no third-party screenshots or fonts.
- All interface previews, icons, player desert scene, and topology diagrams are inline HTML/CSS/SVG authored in this repo. `intro.js` and the base palette tokens are adapted from `malpern/churn-tvos/site` (MIT), with only the tagline changed to PRODUCT.md's `"for those who hate streaming apps, and love open source."`

## Do's and Don'ts
### Do:
- Do use lowercase churn in prose and code commands, reserving capital-C Churn for the intro wordmark and brand header.
- Do use relative asset paths (assets/icon.png, style.css, site.js) so the site serves from the GitHub Pages /churn/ project subpath as well as a root domain.
- Do label every simulated interface figure, exit IP, seed count, or progress value as sample or simulated data, and use RFC 5737 documentation IP ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24) for sample addresses.
- Do keep body text at 17px/1.55 and never render text below 12px, including badges, timecodes, and metadata rows.
- Do draw icons as inline stroke SVGs (stroke-width 1.6–1.7, currentColor) inside <svg aria-hidden="true"> and keep controls reachable with a visible 2px peach :focus-visible outline.
- Do honor prefers-reduced-motion by skipping the intro overlay, disabling smooth scrolling, and collapsing CSS animations and transitions to near-zero duration.
- Do credit MIT-licensed sources and upstream services in the footer and document the provenance of every raster in site/README.md.

### Don't:
- Don't place eyebrow, kicker, or pill labels above section headings (h1, h2); lead sections directly with the headline.
- Don't use unicode glyphs (▶, ⇣, ⌕, ▦) as stand-in icons, or load icon fonts and external script/CDN dependencies.
- Don't ship scraped posters, cached Jellyfin images, or third-party app screenshots; draw interface specimens and artwork in HTML, CSS, and SVG.
- Don't link to App Store or TestFlight builds for churn's Apple clients; link to clients/apple source with Xcode 26+ and OS 26+ build requirements, and never conflate them with malpern's separate Churn Home TestFlight.
- Don't invent customer quotes, benchmarks, download-speed claims, pricing tiers, or download counts.
- Don't add drop shadows to feature or platform cards, neon glow shadows on dark backgrounds, or repeating-gradient stripes; use hairline dividers for nested lists.
- Don't loop progress or shimmer animations infinitely; leak-test sweeps run once per triggered test and tunnel packets freeze when the tunnel is down.
- Don't commit without explicit user approval, and never touch unrelated working-tree changes.
