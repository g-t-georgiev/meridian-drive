/**
 * Where world data comes from, under which licence, and what the game must show for it.
 * DATA_SOURCES.md at the repository root is the human-readable version of this list; the
 * importer writes the entries it used into the world manifest (`source.datasets`).
 */

export interface DataSource {
  id: DatasetId;
  name: string;
  url: string;
  licence: string;
  licenceUrl: string;
  /** The credit line to show in the game (credits screen and the map's corner). */
  attribution: string;
  /** Share-alike: a public database derived from it must be offered under the same licence. */
  shareAlike: boolean;
}

export type DatasetId = 'osm' | 'terrain-tiles';

export const DATA_SOURCES: Record<DatasetId, DataSource> = {
  osm: {
    id: 'osm',
    name: 'OpenStreetMap',
    url: 'https://www.openstreetmap.org',
    licence: 'ODbL-1.0',
    licenceUrl: 'https://opendatacommons.org/licenses/odbl/1-0/',
    attribution: '© OpenStreetMap contributors',
    shareAlike: true,
  },
  'terrain-tiles': {
    id: 'terrain-tiles',
    name: 'Terrain Tiles on AWS (Terrarium)',
    url: 'https://registry.opendata.aws/terrain-tiles/',
    licence: 'Various open licences, per source (see the attribution document)',
    licenceUrl: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
    attribution: 'Elevation: Terrain Tiles (Mapzen / Tilezen) from USGS 3DEP, SRTM, GMTED2010, ETOPO1 and others',
    shareAlike: false,
  },
};

/** The manifest's record of one dataset. */
export type DatasetCredit = Pick<DataSource, 'id' | 'name' | 'licence' | 'licenceUrl' | 'attribution' | 'shareAlike'>;

/** Credits for the datasets used, and the one-line attribution built from them. */
export function attributionFor(ids: readonly DatasetId[]): { datasets: DatasetCredit[]; text: string } {
  const datasets = [...new Set(ids)].map((id) => {
    const { name, licence, licenceUrl, attribution, shareAlike } = DATA_SOURCES[id];
    return { id, name, licence, licenceUrl, attribution, shareAlike };
  });
  return { datasets, text: datasets.map((d) => d.attribution).join('; ') };
}
