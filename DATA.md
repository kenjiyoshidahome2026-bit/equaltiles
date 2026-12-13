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

National LoD2 buildings (roof shapes as triangle meshes, [`SPEC.md`](SPEC.md) §5) are merged into the
default buildings bundle when it is baked: where a country has LoD2, its meshes (layer `buildings3d`)
replace the footprints of the same buildings in that tile, and buildings across the border or missing
from the national source stay as footprints. Countries so far: the Netherlands (3DBAG), Switzerland
(swissBUILDINGS3D), Luxembourg (ACT) and Estonia. This bundle is served for the reference viewer;
the buildings data set on Hugging Face is the OpenStreetMap one.

## Where

- Hugging Face: <https://huggingface.co/KenjiYoshida> (data sets named `equaltiles-*`)
- Live tiles used by the reference viewer are served from Cloudflare R2.

## Sources and licenses

- OpenStreetMap: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/). Bundles made from OSM are ODbL.
- Overture Maps Foundation: buildings theme, under the licenses stated by Overture for that theme.
- GEBCO 2026 Grid: GEBCO Compilation Group (2026).
- 3DBAG: 3DBAG by tudelft3d and 3DGI, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (<https://3dbag.nl>).
- swissBUILDINGS3D: © swisstopo, under the [swisstopo terms for free geodata](https://www.swisstopo.admin.ch/en/terms-and-conditions) (source must be named).
- Luxembourg 3D buildings: Administration du cadastre et de la topographie (ACT), Luxembourg, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (<https://data.public.lu>).
- Estonia LOD2 buildings: Building 3D model data: Republic of Estonia Land and Spatial Development Board 2026, under the [Land and Spatial Development Board open data licence](https://geoportaal.maaruum.ee/opendata-licence) (source and licence link must be given).
- Other elevation sources are listed in the `index.json` and the data set card of each bundle.

Please keep the attribution of the sources when you use the tiles.
