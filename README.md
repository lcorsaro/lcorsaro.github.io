# GPOE Aurora

Tells you when and where to go to see the aurora around Fairbanks. Built for MIT GPOE 2027.
It is a plain website: no server, no keys, no build step. It installs on phones and laptops.

## Put it online with GitHub Pages
1. On github.com, make a new **public** repository, for example `gpoe-aurora`.
   If you already uploaded the earlier version, use the same repository and overwrite the files.
2. Choose **Add file > Upload files** and drag in everything *inside* this folder, including `vendor` and `icons`.
   `index.html` must sit at the top level. Click **Commit changes**.
3. Go to **Settings > Pages**, choose **Deploy from a branch**, then `main` and `/ (root)`, and save.
4. After a minute or two it is live at `https://YOUR-NAME.github.io/gpoe-aurora/`.

Any other host that serves plain files over https works too.

## Install it
- **iPhone, iPad:** open the address in Safari, Share, **Add to Home Screen**.
- **Android:** open it in Chrome, menu, **Install app**.
- **Laptop:** open it in Chrome or Edge, install icon in the address bar.

## Change it
- `sites.js`: the sites, pins, drive times and quality weights. **Check these first.**
- `index.html`: the Links page is the list near the bottom.
- `engine.js`: the prediction. `GO` and `MAYBE` set how picky it is.
- After any change, raise the number in `VERSION` in `sw.js`.

## Poker Flat magnetometer
Browsers cannot read UAF's server directly, so GitHub does it: `tools/poker.mjs` runs about every 10 minutes and writes
`poker.json` to a branch called `data`. To switch it on, copy `tools/poker.yml` to `.github/workflows/poker.yml`.
If the chart stops, look at `log.txt` on the `data` branch.

## How Good / Maybe / No is decided
Aurora strength x clear sky x darkness x site quality. The cut-offs are `GO` and `MAYBE` in `engine.js`.
- Up to about 1 hour ahead: solar wind measured upstream, converted to Kp (Newell et al. 2008) and timed by its speed.
- Now: OVATION, plus the College magnetometer to spot substorms.
- Hours to days: NOAA's three-day Kp forecast and a simple auroral oval model.
- Sky: ECMWF 9 km, the model Windy shows by default, through Open-Meteo.

The cut-offs are judgement, not a fit to past nights.

## Limits
- Alerts work only while the app is open.
- Open-Meteo is free for non-commercial use, up to 10,000 calls a day per internet address.

Data: NOAA SWPC, USGS Geomagnetism Program, GFZ Potsdam (CC BY 4.0), UAF Geophysical Institute, Open-Meteo.com (CC BY 4.0), OpenStreetMap contributors, USGS The National Map, Windy.com. Map library: Leaflet (BSD-2). Fonts: Barlow (OFL).
