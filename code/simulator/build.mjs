import { copyFile } from 'node:fs/promises';
import { build } from 'esbuild';

const options = { bundle: true, format: 'esm', platform: 'browser', minify: true, legalComments: 'linked' };
await Promise.all([
  build({ ...options, entryPoints: ['flood-scene.js'], outfile: 'dist/flood-scene.js' }),
  build({ ...options, entryPoints: ['guardian-scene.js', 'naver-flood-map.js', 'operator-world.js', 'family-scene.js', 'map-credits.js', 'map-zoom.js'], outdir: 'dist', splitting: true,
    chunkNames: 'guardian-chunks/[name]-[hash]' })
]);
await Promise.all([
  copyFile('node_modules/three/LICENSE', 'dist/THREE-LICENSE.txt'),
  copyFile('flood-scene.d.ts', 'dist/flood-scene.d.ts'),
  copyFile('scene-data.d.ts', 'dist/scene-data.d.ts'),
  copyFile('district-depth-field.d.ts', 'dist/district-depth-field.d.ts'),
  copyFile('guardian-scene.d.ts', 'dist/guardian-scene.d.ts'),
  copyFile('map-credits.d.ts', 'dist/map-credits.d.ts'),
  copyFile('map-zoom.d.ts', 'dist/map-zoom.d.ts'),
  copyFile('family-scene.d.ts', 'dist/family-scene.d.ts'),
  copyFile('operator-inspection.d.ts', 'dist/operator-inspection.d.ts'),
  copyFile('operator-world.d.ts', 'dist/operator-world.d.ts'),
  copyFile('naver-flood-map.d.ts', 'dist/naver-flood-map.d.ts')
]);
