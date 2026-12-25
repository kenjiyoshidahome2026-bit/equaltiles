# EqualTiles data

This text is licensed CC BY 4.0. Each data set carries the license of its sources.

All bundles follow [`SPEC.md`](SPEC.md): one PMTiles archive per base face plus `index.json`.

## The Earth

All Earth bundles use the authalic latitude on WGS84 (`"lat": "authalic"` in `index.json`); bundles made before
2026-12-20 on the geodetic latitude are withdrawn and must not be mixed with these. Sizes are as of 20 December 2026.

| Data set (Hugging Face) | Content | Levels | Tiles | Size |
|---|---|---|---|---|
| [`equaltiles-osm-mlt`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-osm-mlt) | OpenStreetMap base map: land, water, land use, roads (MLT) | 4, 6, 8, 10, 12 | 31.1 million | 20.0 GB |
| `equaltiles-osm-mlt/places/` | Place names from OpenStreetMap (MLT) | 2, 6, 10 | 0.83 million | 0.21 GB |
| [`equaltiles-osm`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-osm) | OpenStreetMap buildings, heights where known, ground height (MLT) | 12 | 5.38 million | 8.3 GB |
| [`equaltiles-dem`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-dem) | Land and sea-floor elevation, whole metres (`hpxd` v4) | 0, 1, 3, 5, 7, 9 | 0.72 million | 19.4 GB |
| [`equaltiles-sentinel2`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-sentinel2) | Sentinel-2 true colour of all land, about 12 m per pixel (WebP) | 0–11 | | 99.2 GB |

The reference viewer also reads, from Cloudflare R2:

- a light copy of the imagery (levels 0–9, 9.4 GB);
- a richer buildings bundle (about 39 GB): Overture Maps buildings everywhere, OpenStreetMap 3D buildings,
  and national LoD2 buildings (roof shapes as triangle meshes, [`SPEC.md`](SPEC.md) §5) merged in where a
  country has them: the Netherlands (3DBAG), Switzerland (swissBUILDINGS3D), Luxembourg (ACT), Estonia, and
  Japan (GSI buildings with PLATEAU LoD2). Where a country has LoD2, its meshes replace the footprints of the
  same buildings in that tile; buildings across the border or missing from the national source stay as
  footprints. The buildings data set on Hugging Face is the OpenStreetMap one.

## The Moon and the planets

Each body is tiled on its own sphere or ellipsoid, named by `ellipsoid` in `index.json` ([`SPEC.md`](SPEC.md) §2).
Do not mix these bundles with those of the Earth or of another body. Sizes are as of 22 December 2026.

| Data set (Hugging Face) | Content | Levels | Tiles | Size |
|---|---|---|---|---|
| [`equaltiles-moon-dem`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-moon-dem) | Moon elevation, about 54 m, whole metres above the 1737.4 km sphere (`hpxd` v3) | 0, 2, 4, 6 | 52,428 | 6.05 GB |
| [`equaltiles-moon-color`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-moon-color) | Moon colour without shadows, about 430 m per pixel (WebP) | 0–4 | 4,092 | 20.7 MB |
| [`equaltiles-mars-dem`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-mars-dem) | Mars elevation, about 212 m, whole metres above the areoid (`hpxd` v3) | 1, 3, 5 | 13,104 | 1.62 GB |
| [`equaltiles-mars-color`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-mars-color) | Mars colour, Viking, about 212 m per pixel, shadows included (WebP) | 0–6 | 65,532 | 534 MB |
| [`equaltiles-venus-dem`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-venus-dem) | Venus elevation, about 3 km, whole metres above the 6051.8 km sphere; gaps near the poles interpolated (`hpxd` v3) | 0, 2 | 204 | 47.8 MB |
| [`equaltiles-venus-color`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-venus-color) | Venus radar image (Magellan SAR, speckle-reduced and coloured by height), about 380 m per pixel (WebP) | 0–6 | 65,532 | 0.26 GB |
| [`equaltiles-mercury-dem`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-mercury-dem) | Mercury elevation, about 610 m, whole metres above the 2439.4 km sphere (`hpxd` v3) | 1, 3 | 816 | 137 MB |
| [`equaltiles-mercury-color`](https://huggingface.co/datasets/KenjiYoshida/equaltiles-mercury-color) | Mercury enhanced colour, about 610 m per pixel (WebP) | 0–4 | 4,092 | 66.2 MB |

In the viewer: [Moon](https://equaltiles.org/viewer/?src=moon), [Mars](https://equaltiles.org/viewer/?src=mars),
[Venus](https://equaltiles.org/viewer/?src=venus), [Mercury](https://equaltiles.org/viewer/?src=mercury).

## Where

- Hugging Face: <https://huggingface.co/KenjiYoshida> (data sets named `equaltiles-*`)
- Live tiles used by the reference viewer are served from Cloudflare R2.

## Sources and licenses

- OpenStreetMap: © OpenStreetMap contributors, [ODbL 1.0](https://opendatacommons.org/licenses/odbl/). Bundles made from OSM are ODbL.
- Mapterhorn terrain (land elevation): © Mapterhorn (<https://mapterhorn.com/attribution>), compiled from 145 sources incl. Copernicus GLO-30 (© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved), USGS 3DEP, swisstopo swissALTI3D, IGN RGE ALTI and national agencies.
- Japan elevation: 出典：国土地理院 基盤地図情報 数値標高モデル 10 m メッシュ（DEM10B）(Geospatial Information Authority of Japan). 測量法に基づく国土地理院長承認(使用)R 8JHs 701.
- GEBCO 2026 Grid: GEBCO Compilation Group (2026), sea floor.
- GHS-BUILT-H R2023A (European Commission, Joint Research Centre), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): used to estimate the ground in cities that only have GLO-30.
- Smart Maps Global Elevation Tiles (GEL), CC0: water and coastline mask of the two coarsest elevation levels.
- ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Overture Maps Foundation: buildings theme, under the licenses stated by Overture for that theme.
- 3DBAG: 3DBAG by tudelft3d and 3DGI, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (<https://3dbag.nl>).
- swissBUILDINGS3D: © swisstopo, under the [swisstopo terms for free geodata](https://www.swisstopo.admin.ch/en/terms-and-conditions) (source must be named).
- Luxembourg 3D buildings: Administration du cadastre et de la topographie (ACT), Luxembourg, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/) (<https://data.public.lu>).
- Estonia LOD2 buildings: Building 3D model data: Republic of Estonia Land and Spatial Development Board 2026, under the [Land and Spatial Development Board open data licence](https://geoportaal.maaruum.ee/opendata-licence) (source and licence link must be given).
- Japan buildings: 出典：国土地理院 (GSI vector tiles) and PLATEAU (MLIT), CC BY 4.0.
- Moon elevation: NASA LRO LOLA Team; SLDEM2015: NASA / JAXA SELENE/Kaguya Team (Barker, M. K. et al. 2016, Icarus 273, 346–355); south pole: Barker, M. K. et al. 2023, Planet. Sci. J. 4:183. Open, with attribution.
- Moon colour: NASA's Scientific Visualization Studio, CGI Moon Kit; LROC: NASA/GSFC/Arizona State University. Open, with attribution.
- Mars elevation: USGS Astrogeology, Mars MGS MOLA – MEX HRSC Blended DEM Global 200m v2 (Fergason, R. L., Hare, T. M. & Laura, J. 2018); MGS MOLA: NASA/GSFC MGS MOLA Science Team (CC0); Mars Express HRSC: ESA/DLR/FU Berlin ([CC BY-SA 3.0 IGO](https://creativecommons.org/licenses/by-sa/3.0/igo/)). The bundle is CC BY-SA 3.0.
- Mars colour: NASA/JPL Viking Orbiter; MDIM 2.1 mosaic: USGS Astrogeology Science Center; colorization: NASA Ames Research Center. Public domain, keep the credit.
- Venus elevation and radar image: NASA/JPL (Magellan); USGS Astrogeology Science Center. Public domain, keep the credit.
- Mercury elevation and colour: NASA/Johns Hopkins University Applied Physics Laboratory/Carnegie Institution of Washington (MESSENGER); USGS Astrogeology Science Center (elevation: Becker, K. J. et al. 2016). Public domain, keep the credit.
- NASA, JAXA, ESA, USGS and the authors above do not endorse these data sets.
- The full list of the Earth's elevation sources is in `ATTRIBUTION.txt` and the data set card of each bundle.

Please keep the attribution of the sources when you use the tiles.
