import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, link, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { operatorSite, validCityPack } from './operator-world-data.js';

// Package the licensed local basemap next to a build. Source material stays outside Git.
const [source, destination] = process.argv.slice(2);
if (!source || !destination || process.argv.length !== 4) {
  throw Error('Usage: node prepare-operator-world.mjs <relief data directory> <output.json>');
}
const layers = {
  terrain: 'terrain-v2/terrain.json',
  buildings: 'terrain-context-v2/buildings.geojson',
  roads: 'terrain-context-v2/roads.geojson',
  greenspace: 'terrain-context-v2/greenspace.geojson',
  coast: 'coast-v2/coast.geojson'
};
const data = { version: 1, site_id: operatorSite };
const tags = new Set(['osm_type', 'osm_id', 'osm_version', 'building', 'height_m', 'levels', 'height_source',
  'height', 'building:levels', 'highway', 'leisure', 'natural', 'kind', 'surface', 'osm_way_ids']);
for (const [key, filename] of Object.entries(layers)) {
  const layer = JSON.parse(await readFile(join(source, filename), 'utf8'));
  if (key === 'terrain') {
    const { columns, rows, bounds, elevationsM, units, verticalDatum } = layer;
    data.terrain = { columns, rows, bounds, elevationsM, units, verticalDatum };
  } else {
    data[key] = { type: 'FeatureCollection', features: layer.features.map(({ geometry, properties }) => ({
      type: 'Feature', geometry, properties: Object.fromEntries(Object.entries(properties).filter(([tag]) => tags.has(tag)))
    })) };
  }
}
if (!validCityPack(data)) throw Error('Incomplete DEM, street, building, green space or coastline data.');
data.attribution = {
  buildings_roads_green_coast: { author: '© OpenStreetMap contributors', license: 'ODbL 1.0',
    source: 'https://www.openstreetmap.org/copyright', terms: 'https://opendatacommons.org/licenses/odbl/1-0/' },
  terrain: { author: 'Neal and Hawker (2023), University of Bristol, FABDEM V1-2, regional crop',
    license: 'CC BY-NC-SA 4.0', source: 'https://doi.org/10.5523/bris.s5hqmjcdj8yo2ibzi9b4ew3sn',
    terms: 'https://creativecommons.org/licenses/by-nc-sa/4.0/' }
};
const output = resolve(destination);
const bytes = Buffer.from(JSON.stringify(data) + '\n');
await mkdir(dirname(output), { recursive: true });
const temporary = output + '.' + randomUUID() + '.tmp';
await writeFile(temporary, bytes, { flag: 'wx' });
try {
  // Publish the complete file at once. Concurrent, identical preparation is harmless.
  await link(temporary, output);
} catch (error) {
  if (error.code !== 'EEXIST' || !(await readFile(output)).equals(bytes)) throw error;
} finally {
  await unlink(temporary);
}
console.log(JSON.stringify({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  buildings: data.buildings.features.length, roads: data.roads.features.length,
  greenspace: data.greenspace.features.length, coast: data.coast.features.length,
  dem: [data.terrain.columns, data.terrain.rows] }));
