# EqualTiles data

This text is licensed CC BY 4.0. Each data set carries the license of its sources.

All bundles follow [`SPEC.md`](SPEC.md): one PMTiles archive per base face plus `index.json`.
Sizes are as of December 2026.

| Bundle | Content | Tiles | Size |
|---|---|---|---|
| Base map | OpenStreetMap vector base map (MLT) | 40.9 million | 33.4 GB |
| Buildings | Building footprints from OpenStreetMap, with heights where known (MLT) | | 9.9 GB |
| Plus | Green areas and place names from OpenStreetMap (MLT) | | 7.6 GB |
| Elevation | Global land and sea-floor elevation | 1.31 million | 39.6 GB |
| Overture buildings | 2.54 billion building footprints from Overture Maps (MLT) | | 24.6 GB |
| Netherlands LoD2 | 10.8 million buildings with roof shapes from 3DBAG v2025.09.03 LoD2.2, as triangle meshes (MLT, overlay) | 14,124 | 1.81 GB |
| Switzerland LoD2 | 2.3 million buildings with roof shapes from swissBUILDINGS3D 3.0 Beta, as triangle meshes (MLT, overlay) | 14,337 | 1.08 GB |

The LoD2 bundles are overlays: a reader puts them on top of a buildings bundle, and each mesh
hides only the footprints under it (`covers` in [`SPEC.md`](SPEC.md) §7). Buildings across the
border, and buildings missing from the national source, stay.

## Where

- Hugging Face: <https://huggingface.co/KenjiYoshida> (data sets named `equaltiles-*`)
- Live tiles used by the reference viewer are served from Cloudflare R2.

## Sources and licenses

- OpenStreetMap: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/). Bundles made from OSM are ODbL.
- Overture Maps Foundation: buildings theme, under the licenses stated by Overture for that theme.
- GEBCO 2026 Grid: GEBCO Compilation Group (2026).
- 3DBAG: 3DBAG by tudelft3d and 3DGI, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (<https://3dbag.nl>).
- swissBUILDINGS3D: © swisstopo, under the [swisstopo terms for free geodata](https://www.swisstopo.admin.ch/en/terms-and-conditions) (source must be named).
- Other elevation sources are listed in the `index.json` and the data set card of each bundle.

Please keep the attribution of the sources when you use the tiles.
