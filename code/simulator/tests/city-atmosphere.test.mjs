import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createCityAtmosphere, collectRoadLamps, solarPosition, applyNightWindows } from '../city-atmosphere.js';

const origin = { lat: 40, lon: 135 };

test('KST timestamps and UTC offsets agree, with sunrise east and sunset west', () => {
  const local = solarPosition('2025-03-20T12:00', origin);
  assert.deepEqual(local, solarPosition('2025-03-20T03:00:00Z', origin));
  assert.deepEqual(local, solarPosition('2025-03-20T12:00:00+09:00', origin));
  assert.ok(local.altitudeDeg > 43 && local.altitudeDeg < 55);
  assert.ok(solarPosition('2025-03-20T07:00', origin).x > 0.8);
  assert.ok(solarPosition('2025-03-20T17:00', origin).x < -0.8);
  assert.ok(solarPosition('2025-03-20T00:00', origin).altitudeDeg < -40);
  assert.equal(solarPosition('12:00', origin), null);
  assert.equal(solarPosition(1e30, origin), null);
  assert.equal(solarPosition('2025-03-20T12:00', { lat: 140, lon: 135 }), null);
});

test('only mapped eligible roads with usable ground receive bounded lamp instances', () => {
  const feature = (highway, coordinates) => ({
    properties: {highway}, geometry: {type: 'LineString', coordinates}
  });
  const roads = {features: [feature('footway', [[0, 50], [10000, 50]]),
    feature('secondary', [[0, 0], [10000, 0]])]};
  const groundY = x => x < 100 ? null : 7.5;
  const lamps = collectRoadLamps(roads, p => new THREE.Vector2(...p), groundY);
  const terrain = { project: (lon, lat) => ({ x: lon, z: lat }) };
  assert.deepEqual(collectRoadLamps(roads, ([lon, lat]) => terrain.project(lon, lat), groundY), lamps);
  assert.equal(lamps.length, 96);
  assert.ok(lamps.every(light => light.y === 7.5 && light.x >= 100 && light.z === 3.5));
});

test('night pools and windows brighten without introducing a light per road position', () => {
  const scene = new THREE.Scene();
  const originalFog = new THREE.Fog(0x777777, 400, 2600);
  scene.fog = originalFog;
  const skyLight = new THREE.HemisphereLight(0xeeeeee, 0x444444, 1.3);
  const sun = new THREE.DirectionalLight(0xffffdd, 3);
  scene.add(skyLight, sun);
  const lamps = Array.from({length: 150}, (_, i) => ({ x: i, y: 0, z: i }));
  const atm = createCityAtmosphere({scene, origin, hemisphere: skyLight, sun, lampPositions: lamps});
  const nightUniform = atm.nightMix;
  const shader = {fragmentShader:'#include <emissivemap_fragment>', uniforms:{}};
  applyNightWindows(shader, nightUniform);
  assert.strictEqual(shader.uniforms.cityNightMix, nightUniform);
  assert.ok(shader.fragmentShader.includes('totalEmissiveRadiance'));
  atm.setTime('2025-03-20T12:00');
  const daySky = atm.skyColor.clone();
  const sky = scene.getObjectByName('Coastal sky');
  const {cloudTile, storm, zenith} = sky.material.uniforms;
  const tile = cloudTile.value, initialZenith = zenith.value.clone(), initialSun = sun.intensity;
  assert.equal(sky.geometry.attributes.position.count, 3);
  assert.equal(tile.image.data.byteLength, 128 * 128);
  assert.ok(!initialZenith.equals(daySky));
  atm.setRain(12);
  const lightCover = storm.value;
  assert.ok(lightCover > 0 && lightCover < 1);
  atm.setRain(120);
  assert.equal(storm.value, 1);
  assert.ok(sun.intensity < initialSun && !atm.skyColor.equals(daySky));
  assert.strictEqual(cloudTile.value, tile);
  atm.setRain(120, false);
  assert.equal(sky.material.uniforms.scenarioSky.value, false);
  assert.equal(storm.value, 0);
  assert.ok(atm.skyColor.equals(daySky));
  assert.equal(sun.intensity, initialSun);
  atm.setRain(0);
  assert.equal(sky.material.uniforms.scenarioSky.value, true);
  assert.ok(atm.skyColor.equals(daySky) && zenith.value.equals(initialZenith));
  assert.equal(sun.intensity, initialSun);
  assert.equal(atm.nightMix.value, 0);
  assert.equal(atm.lamps.children[2].visible, false);
  atm.setTime('2025-03-20T22:00');
  assert.equal(atm.nightMix.value, 1);
  assert.equal(atm.lamps.children[2].visible, true);
  assert.equal(sun.intensity, 0);
  assert.ok(skyLight.intensity > 0 && !atm.skyColor.equals(daySky));
  assert.ok(!zenith.value.equals(initialZenith));
  assert.ok(scene.fog.color.equals(atm.skyColor));
  assert.equal(atm.setTime('unknown time'), false);
  assert.equal(atm.nightMix.value, 1);
  assert.equal(atm.lamps.children.length, 3);
  assert.ok(atm.lamps.children.every(mesh => mesh.isInstancedMesh && mesh.count === 96));
  atm.setQuality('low');
  assert.ok(atm.lamps.children.every(mesh => mesh.count === 28));
  atm.setQuality('high');
  assert.ok(atm.lamps.children.every(mesh => mesh.count === 96));
  assert.equal(scene.children.filter(child => child.isLight).length, 2);
  let tileReleased = false;
  tile.addEventListener('dispose', () => { tileReleased = true; });
  atm.dispose();
  assert.ok(tileReleased && !sky.parent);
  assert.equal(sun.intensity, 3);
  assert.equal(skyLight.intensity, 1.3);
  assert.equal(scene.fog, originalFog);
  assert.equal(scene.background, null);
  assert.equal(scene.children.length, 2);
});
