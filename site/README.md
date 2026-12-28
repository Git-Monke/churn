# churn website

Static single-page site for [Git-Monke/churn](https://github.com/Git-Monke/churn), deployed to GitHub Pages at <https://git-monke.github.io/churn/> by [`.github/workflows/pages.yml`](../.github/workflows/pages.yml).

No build step, dependencies, analytics, or external requests: `index.html`, `style.css`, `intro.js`, and `site.js` load directly from this folder. All asset URLs are relative so the site works from the `/churn/` project subpath as well as from a custom domain or local file server.

## Local preview

```sh
python3 -m http.server 8000 -d site
# open http://localhost:8000
```

Append `?intro` to replay the intro animation (`sessionStorage` plays it once per tab session). `?nointro` skips it. `prefers-reduced-motion` skips it automatically.

## Deploying

GitHub Pages serves from **GitHub Actions** (configured under **Settings → Pages → Build and deployment → Source**).

Every push to `main` that touches `site/**` or `.github/workflows/pages.yml` runs `.github/workflows/pages.yml` automatically. You can also run **Deploy website to GitHub Pages** manually from the **Actions** tab (`workflow_dispatch`).

## Asset provenance

- `assets/og.png` (1200×630): authored OpenGraph link-preview card (title, official tagline, `icon.png`, palette pills) rendered locally with headless Chromium from HTML/CSS on the site’s coffee-and-peach tokens — no third-party screenshots or fonts.
- `assets/icon.png` (512×512) and `assets/favicon.png` (64×64): the Churn "C" mark shared with `clients/apple` AppIcon and `malpern/churn-tvos/site/assets/` (MIT, adapted by `malpern` / Churn Home).
- `intro.js` and the intro animation/CSS tokens: adapted from `malpern/churn-tvos/site` (MIT), credited in the page footer. Only the intro tagline text is changed, to the official tagline from `PRODUCT.md`.
- Dashboard previews, VPN topology, player desert artwork, and demo data: authored inline HTML/CSS/SVG in this repo. All previews run on labeled sample data; documentation-range IPs (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`) are used for sample VPN exit addresses. No movie posters or third-party screenshots are shipped.
