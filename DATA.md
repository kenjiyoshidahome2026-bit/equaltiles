# EqualTiles data

This text is licensed CC BY 4.0. Each data set carries the license of its sources.

All bundles follow [`SPEC.md`](SPEC.md): one PMTiles archive per base face plus `index.json`.
Sizes are as of December 2026.

| Bundle | Content | Levels | Tiles | Size |
|---|---|---|---|---|
| Base map | Roads, rail, water, land, boundaries from OpenStreetMap (MLT) | Norder 0–12 | 40.9 million | 33.4 GB |
| Buildings | Building footprints with heights where known, from OpenStreetMap (MLT) | Norder 12 | | 9.9 GB |
| Plus | Green areas and place names from OpenStreetMap (MLT) | | | 7.6 GB |
| Elevation | Global land and sea-floor elevation | | 1.31 million | 39.6 GB |
| Overture buildings | 2.54 billion building footprints from Overture Maps (MLT) | | | 24.6 GB |

## Where

- Hugging Face: <https://huggingface.co/KenjiYoshida> (data sets named `equaltiles-*`)
- Live tiles used by the reference viewer are served from Cloudflare R2.

## Sources and licenses

- OpenStreetMap: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/). Bundles made from OSM are ODbL.
- Overture Maps Foundation: buildings theme, under the licenses stated by Overture for that theme.
- GEBCO 2026 Grid: GEBCO Compilation Group (2026).
- Other elevation sources are listed in the `index.json` and the data set card of each bundle.

Please keep the attribution of the sources when you use the tiles.
