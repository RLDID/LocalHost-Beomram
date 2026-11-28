import * as THREE from 'three';
import { createCoastalSky } from './city-sky.js';

const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const LAMP_LIMIT = 96;
const LOW_LAMP_LIMIT = 28;
const ROAD_TYPES = new Set(['primary', 'secondary', 'tertiary', 'residential', 'living_street', 'unclassified', 'pedestrian']);
const color = hex => new THREE.Color(hex);
const skyPalette = [color(0x283d56), color(0xd9a88d), color(0xacccdf)];
const zenithPalette = [color(0x111e36), color(0x7f8ab0), color(0x568bc2)];
const stormHorizon = [color(0x26374d), color(0x7f939f)];
const stormZenith = [color(0x101c2d), color(0x627889)];
const upperPalette = [color(0xb4c8e8), color(0xffe0c0), color(0xe4f2ff)];
const groundPalette = [color(0x454d60), color(0x655857), color(0x6d7769)];
const sunPalette = [color(0xff9f60), color(0xffedc8)];

function timestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (Number.isFinite(value)) return value;
  if (typeof value !== 'string') return NaN;
  const input = value.trim();
  // Treat a local simulation timestamp as KST, independently of the device timezone.
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/i.test(input)) return NaN;
  return Date.parse(/[zZ]|[+-]\d{2}:\d{2}$/.test(input) ? input : input + '+09:00');
}

function validPoint(point) {
  return point && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lon) && Math.abs(point.lon) <= 180;
}

// Approximate solar position; NOAA General Solar Position Calculations:
// https://gml.noaa.gov/grad/solcalc/solareqns.PDF . The world axes are east, up, south.
export function solarPosition(instant, point) {
  const ms = timestamp(instant);
  if (!Number.isFinite(ms) || !validPoint(point)) return null;
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return null;
  const year = date.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const daysInYear = (Date.UTC(year + 1, 0, 1) - jan1) / DAY_MS;
  const yearAngle = 2 * Math.PI * ((ms - jan1) / DAY_MS - 0.5) / daysInYear;
  const s = Math.sin(yearAngle), c = Math.cos(yearAngle);
  const s2 = Math.sin(2 * yearAngle), c2 = Math.cos(2 * yearAngle);
  const equationMinutes = 229.18 * (0.000075 + 0.001868 * c - 0.032077 * s - 0.014615 * c2 - 0.040849 * s2);
  const decl = 0.006918 - 0.399912 * c + 0.070257 * s - 0.006758 * c2 + 0.000907 * s2
    - 0.002697 * Math.cos(3 * yearAngle) + 0.00148 * Math.sin(3 * yearAngle);
  const minutesUTC = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  const hour = ((minutesUTC + equationMinutes + 4 * point.lon) / 4 - 180) * RAD;
  const lat = point.lat * RAD;
  const x = -Math.cos(decl) * Math.sin(hour);
  const y = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hour);
  const z = Math.sin(lat) * Math.cos(decl) * Math.cos(hour) - Math.cos(lat) * Math.sin(decl);
  return { x, y, z, altitudeDeg: Math.asin(THREE.MathUtils.clamp(y, -1, 1)) / RAD };
}

/**
 * Sample illustrative kerbside lights once. The scene's project([lon,lat]) returns Vector2(east,south).
 * With a terrain sampler pass ([lon,lat]) => terrain.project(lon,lat), which returns {x: east, z: south}.
 */
export function collectRoadLamps(roads, project, groundYAtWorld = () => 0) {
  if (typeof project !== 'function') return [];
  const cells = new Map();
  for (const road of roads?.features || []) {
    if (!ROAD_TYPES.has(road.properties?.highway)) continue;
    const geometry = road.geometry;
    const lines = geometry?.type === 'LineString' ? [geometry.coordinates] :
      geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const line of lines) {
      let untilNext = 20;
      for (let i = 1; i < line.length; i++) {
        const a = project(line[i - 1]), b = project(line[i]);
        if (!a || !b) continue;
        const az = a.z ?? a.y, bz = b.z ?? b.y;
        const dx = b.x - a.x, dz = bz - az;
        const length = Math.hypot(dx, dz);
        if (!(length > 0) || !Number.isFinite(length)) continue;
        for (; untilNext < length; untilNext += 68) {
          const x = a.x + (untilNext * dx - 3.5 * dz) / length;
          const z = az + (untilNext * dz + 3.5 * dx) / length;
          const key = Math.floor(x / 36) + ',' + Math.floor(z / 36);
          if (cells.has(key)) continue;
          const y = groundYAtWorld(x, z);
          if (Number.isFinite(y)) cells.set(key, { x, y, z });
        }
        untilNext -= length;
      }
    }
  }
  return [...cells.values()].sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z).slice(0, LAMP_LIMIT);
}

/** Emit only behind glazing defined by paintFacades. The room seed stays fixed across a clock change. */
export function applyNightWindows(shader, nightMix) {
  if (!shader.fragmentShader.includes('#include <emissivemap_fragment>') || shader.uniforms.cityNightMix) return;
  shader.uniforms.cityNightMix = nightMix;
  shader.fragmentShader = 'uniform float cityNightMix;\n' + shader.fragmentShader.replace(
    '#include <emissivemap_fragment>',
    `#include <emissivemap_fragment>
    if (vFacadeKind > -0.5 && cityNightMix > 0.002) {
      float occupied=roomNoise(room,vFacadeSeed);
      float openCurtain=roomNoise(room.yx+vec2(37.,13.),vFacadeSeed);
      vec2 cellFootprint=fwidth(gridCoord);
      float curtain=paneEdge(.035,openCurtain>.5?.74:.95,cell.x,clamp(cellFootprint.x,.012,.14));
      // Fade isolated lights once a window bay approaches a single screen pixel.
      float resolved=1.-smoothstep(.4,1.,max(cellFootprint.x,cellFootprint.y));
      float lit=step(1.-cityLitFraction*.52,occupied);
      vec3 light=mix(vec3(.87,.53,.27),vec3(.66,.84,.98),cityNightTemperature+(.5-openCurtain)*.22);
      totalEmissiveRadiance+=cityNightMix*cityGlass*curtain*lit*resolved*light*(.36+.49*openCurtain);
      totalEmissiveRadiance+=cityNightMix*cityCornerTrim*vec3(.073,.041,.019);
    }`
  );
}

function streetMeshes(positions) {
  const group = new THREE.Group();
  group.name = 'Illustrative street lights';
  const points = positions.filter(p => p && [p.x, p.y, p.z].every(Number.isFinite)).slice(0, LAMP_LIMIT);
  if (!points.length) return group;
  const bulbMaterial = new THREE.MeshBasicMaterial({ color: 0xffdf98, toneMapped: false });
  const poolMaterial = new THREE.ShaderMaterial({
    uniforms: { strength: { value: 0 } },
    vertexShader: `varying vec2 poolUv;
      void main(){poolUv=uv; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}`,
    fragmentShader: `uniform float strength; varying vec2 poolUv;
      void main(){float d=length(poolUv*2.0-1.0); float light=1.0-smoothstep(0.0,1.0,d);
        gl_FragColor=vec4(1.0,0.68,0.3,strength*light*light);
        #include <colorspace_fragment>
      }`,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
  });
  const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.10, 0.13, 4.5, 5),
    new THREE.MeshStandardMaterial({ color: 0x555f62, roughness: 0.87 }), points.length);
  const bulb = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 8, 6), bulbMaterial, points.length);
  const pool = new THREE.InstancedMesh(new THREE.PlaneGeometry(12, 12).rotateX(-Math.PI / 2), poolMaterial, points.length);
  pool.renderOrder = 2;
  const matrix = new THREE.Matrix4();
  points.forEach(({x, y, z}, i) => {
    pole.setMatrixAt(i, matrix.makeTranslation(x, y + 2.25, z));
    bulb.setMatrixAt(i, matrix.makeTranslation(x, y + 4.52, z));
    pool.setMatrixAt(i, matrix.makeTranslation(x, y + 0.12, z));
  });
  group.add(pole, bulb, pool);
  return group;
}

/**
 * Call setTime with the simulation clock. Use skyColor when clearing the main viewport.
 * Supply the main scene's existing hemisphere and sun to reuse them; leave portrait lights independent.
 */
export function createCityAtmosphere({ scene, origin, hemisphere, sun, lampPositions = [] }) {
  const skyLight = hemisphere || new THREE.HemisphereLight();
  const direct = sun || new THREE.DirectionalLight();
  if (!hemisphere) scene.add(skyLight);
  if (!sun) scene.add(direct);
  const lamps = streetMeshes(lampPositions);
  scene.add(lamps);
  const previousBackground = scene.background;
  const previousFog = scene.fog;
  const fog = previousFog ? previousFog.clone() : new THREE.Fog(0x9eafb9, 580, 2500);
  scene.fog = fog;
  const skyColor = new THREE.Color();
  scene.background = skyColor;
  const nightMix = { value: 0 };
  const sky = createCoastalSky(scene, skyColor, nightMix);
  let lastPosition, overcast = 0;
  const scratchLight = new THREE.Color();
  const priorDirect = sun ? {position: direct.position.clone(), color: direct.color.clone(), intensity: direct.intensity} : null;
  const priorHemisphere = hemisphere ? {sky: skyLight.color.clone(), ground: skyLight.groundColor.clone(), intensity: skyLight.intensity} : null;

  function apply(position) {
    lastPosition = position;
    const altitude = position.altitudeDeg;
    const bright = THREE.MathUtils.smoothstep(altitude, -7, 9);
    const twilight = THREE.MathUtils.smoothstep(altitude, -10, -1) * (1 - THREE.MathUtils.smoothstep(altitude, -1, 12));
    nightMix.value = 1 - THREE.MathUtils.smoothstep(altitude, -7, 3);
    skyColor.copy(skyPalette[0]).lerp(skyPalette[2], bright).lerp(skyPalette[1], twilight * 0.75);
    skyColor.lerp(scratchLight.copy(stormHorizon[0]).lerp(stormHorizon[1], bright), overcast);
    sky.uniforms.zenith.value.copy(zenithPalette[0]).lerp(zenithPalette[2], bright).lerp(zenithPalette[1], twilight)
      .lerp(scratchLight.copy(stormZenith[0]).lerp(stormZenith[1], bright), overcast);
    sky.uniforms.sunDirection.value.set(position.x, position.y, position.z).normalize();
    sky.uniforms.storm.value = overcast;
    fog.color.copy(skyColor);
    skyLight.color.copy(upperPalette[0]).lerp(upperPalette[2], bright).lerp(upperPalette[1], twilight);
    skyLight.groundColor.copy(groundPalette[0]).lerp(groundPalette[2], bright).lerp(groundPalette[1], twilight);
    skyLight.intensity = (1.02 + bright * .99) * (1 - overcast * .14);
    direct.position.set(position.x, position.y, position.z).multiplyScalar(180).add(direct.target.position);
    direct.color.copy(sunPalette[0]).lerp(sunPalette[1], THREE.MathUtils.smoothstep(altitude, 0, 24));
    direct.intensity = THREE.MathUtils.smoothstep(altitude, -2, 12) * 2.7 * (1 - overcast * .72);
    if (lamps.children.length) {
      const [,bulb,pool] = lamps.children;
      bulb.material.color.copy(scratchLight.setHex(0x747b78)).lerp(upperPalette[1], nightMix.value);
      pool.material.uniforms.strength.value = nightMix.value * 0.36;
      pool.visible = nightMix.value > 0.01;
    }
  }
  // Neutral daylight until the caller has a dated frame and a geographic origin.
  apply({ x: -0.43, y: 0.76, z: 0.48, altitudeDeg: 50 });
  let lastTimeBucket, lastLat, lastLon;
  return {
    skyColor, nightMix, lamps, scenarioSky: sky.uniforms.scenarioSky,
    setRain(mm, scenarioSky = true) {
      sky.uniforms.scenarioSky.value = scenarioSky;
      // Only the scenario has an authored cloud cover and visible-sun model.
      const next = scenarioSky ? .48 * THREE.MathUtils.smoothstep(mm, 0, 20) + .52 * THREE.MathUtils.smoothstep(mm, 16, 120) : 0;
      if (next === overcast) return;
      overcast = next;
      apply(lastPosition);
    },
    setTime(instant, point = origin) {
      const ms = timestamp(instant);
      if (!Number.isFinite(ms) || !validPoint(point)) return false;
      const key = Math.floor(ms / 15000);
      if (key === lastTimeBucket && point.lat === lastLat && point.lon === lastLon) return true;
      const position = solarPosition(ms, point);
      if (!position) return false;
      apply(position);
      lastTimeBucket = key; lastLat = point.lat; lastLon = point.lon;
      return true;
    },
    resetTime() {
      lastTimeBucket = lastLat = lastLon = undefined;
      apply({ x: -0.43, y: 0.76, z: 0.48, altitudeDeg: 50 });
    },
    setQuality(quality) {
      for (const mesh of lamps.children) {
        const all = mesh.instanceMatrix.count;
        mesh.count = quality === 'low' ? Math.min(LOW_LAMP_LIMIT, all) : all;
      }
    },
    dispose() {
      sky.dispose();
      lamps.removeFromParent();
      for (const mesh of lamps.children) { mesh.geometry.dispose(); mesh.material.dispose(); mesh.dispose(); }
      if (scene.background === skyColor) scene.background = previousBackground;
      if (scene.fog === fog) scene.fog = previousFog;
      if (priorHemisphere) {
        skyLight.color.copy(priorHemisphere.sky); skyLight.groundColor.copy(priorHemisphere.ground);
        skyLight.intensity = priorHemisphere.intensity;
      } else skyLight.removeFromParent();
      if (priorDirect) {
        direct.position.copy(priorDirect.position); direct.color.copy(priorDirect.color); direct.intensity = priorDirect.intensity;
      } else direct.removeFromParent();
    }
  };
}
