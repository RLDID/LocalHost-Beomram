// Base-to-top cartographic paint order. These colours describe land cover; floodwater is a separate layer.
const fills = new Map(Object.entries({
  'cover-built':'#bcbab1', 'block-open':'#d3ccba', 'block-dense':'#b8a18e', residential:'#d6beaa',
  commercial:'#b2aea9', retail:'#d8bca9', campus:'#d2c5ac', 'cover-bare':'#cab495',
  'cover-low':'#a9b784', 'cover-tree':'#79956d', construction:'#c7976f',
  farmland:'#b7bd83', meadow:'#b3c889', grass:'#a9c57e', park:'#9aba79', garden:'#a8bd80',
  scrub:'#88a578', forest:'#73946f', parking:'#9b9e9c', playground:'#dbaa8b',
  pitch:'#89b298', plaza:'#dcbda1', island:'#cacf9c'
}));

export function groundPaintLayers(collection) {
  const classes = new Map();
  for (const feature of collection?.features || []) {
    const kind = feature?.properties?.kind;
    if (!classes.has(kind)) classes.set(kind, []);
    classes.get(kind).push(feature);
  }
  return [...fills].filter(([kind]) => classes.has(kind)).map(([kind, fill]) => ({
    kind, fill, features:classes.get(kind)
  }));
}

export function streetSurface(tags = {}) {
  if (!tags) return 'road';
  if ((tags.tunnel && !['no','building_passage'].includes(tags.tunnel)) || tags.indoor === 'yes' || Number(tags.layer) < 0) return 'underground';
  if (tags.footway === 'crossing') return 'crossing';
  if (tags.footway === 'sidewalk' || /^(footway|pedestrian|path|steps|cycleway)$/.test(tags.highway)) return 'walk';
  if (/^(paving_stones|sett|concrete:plates|cobblestone)$/.test(tags.surface)) return 'paved';
  if (tags.service === 'alley' || tags.service === 'parking_aisle') return 'alley';
  return 'road';
}
