import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { fitInsetToMap, personInsetBox } from './person-inset-layout.js';
import { createCameraNavigation } from './camera-navigation.js';
import { createDepthResponse } from './depth-response.js';
import { createTerrainSurface } from './terrain-surface.js';
import { createCityAtmosphere, collectRoadLamps, applyNightWindows } from './city-atmosphere.js';
import { containsXZ, createInundation } from './inundation.js';
import { createRoadDomain } from './road-progression.js';
import { groundPaintLayers, streetSurface } from './city-ground.js';
import { inspectFramePoint, onPointTap, pointDepthLabel } from './point-inspection.js';
import { renderSize, portraitPixels } from './render-size.js';
import { createOperatorBands } from './operator-city-bands.js';
import { depthColorCm } from './operator-district-palette.js';
import { createDistrictLayer } from './operator-district-layer.js';
import { facadeProfile, buildingFinish, paintFacades, pavementMaterial, shoreMaterial, groundMaterial, streetProfile } from './city-materials.js';
import { detailBatch, coastFacing, roofPlacement, referencePoolPlan, addPoolDeck, addServicePlant, addFrontageRoof } from './city-rooftops.js';
import { buildStreetscape } from './city-streetscape.js';
import { depthCentimetres, createOperatorInspection } from './operator-inspection.js';

const R = 6378137;
const DEG = Math.PI / 180;
const color = value => new THREE.Color(value);
const finite = value => typeof value === 'number' && Number.isFinite(value);
const clonePoint = point => ({ lat: point.lat, lon: point.lon });
const reportedCm = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 15 });
function portraitReading(frame) {
  if (frame.depthState === 'unavailable') {
    if (frame.pointInfo?.kind === 'ocean') return '바다';
    if (frame.pointInfo?.kind === 'coast') return '해안 경계';
    return '수심 자료 없음';
  }
  const sampled = frame.pointInfo?.atSource === false;
  const cm = n => {
    const value = depthCentimetres(n);
    return sampled && value > 0 && value < 0.5 ? '<0.5' :
      reportedCm.format(sampled ? Math.round(value) : value);
  };
  const depths = frame.depthState === 'range_only' ? frame.depthRangeM : [frame.depthM];
  return (sampled && depths.some(n => n > 0) ? '약 ' : '') + depths.map(cm).join('–') + ' cm';
}
const pinSizes = {
  city: {stem:105, ring:1, beacon:1, label:113},
  inspection: {stem:11.55, ring:.6, beacon:.64, label:16},
  road: {stem:4.83, ring:.14, beacon:.13, label:5.5}
};

/** Coordinates use metres: east +x, south +z, up +y. No absolute elevation is inferred. */
export function mountFloodScene(container, options = {}) {
  if (!container?.appendChild) throw new TypeError('A scene container is required.');
  if (options.origin && (!finite(options.origin.lat) || !finite(options.origin.lon) || Math.abs(options.origin.lat) > 90 || Math.abs(options.origin.lon) > 180)) {
    throw new TypeError('origin must be a valid WGS84 point.');
  }
  let disposed = false;
  const operatorView = options.view === 'operator';
  const viewCenterX = options.viewCenterX ?? (!operatorView && !options.insetElement ? .4 : .5);
  if (!finite(viewCenterX) || viewCenterX<0 || viewCenterX>1) throw new RangeError('Camera centre must be between 0 and 1.');
  const readOperatorPoint = operatorView ? createOperatorInspection() : null;
  let operatorFrame = null, operatorReading = null, districtField = null;
  let origin = options.origin ? clonePoint(options.origin) : null;
  let snapshot = { runId: null, point: null, validAt: null, dataMode: null,
    depthState: 'unavailable', depthM: null, depthRangeM: null, reason: null,
    extentFeatureCount: 0, extentState: 'unavailable' };
  let frameSource=null, inspected=null, picking=false, fieldRevision=0, labelKey='';
  let weather = 0;
  let scenarioSky = true;
  let background = 'map';
  let preference = options.quality || 'auto';
  let effectiveQuality = 'high';
  let animationId = 0;
  let frames = [];
  let renderTimes = [];
  let lastTick = performance.now();
  let lastStats = lastTick;
  const startedAt = lastTick;
  let slowWindows = 0;
  let lastInset = null;
  let lastSize = '', bufferInfo=null;
  let portraitTop=2;
  let stats = { fps: 0, p95FrameMs: 0, cpuRenderMs: 0, calls: 0, triangles: 0,
    lines: 0, quality: 'high', gpu: '', buildingCount: 0, heightKnownCount: 0,
    estimatedHeightCount: 0, unknownHeightCount: 0, insetRendered: false };
  const initialPosition = new THREE.Vector3(-320, 365, -480);
  const initialTarget = new THREE.Vector3(0, 9, 0);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  const gl=renderer.getContext();
  const viewportLimit=gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const pixelLimit=Math.min(viewportLimit[0],viewportLimit[1],gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.autoClear = false;
  renderer.info.autoReset = false;
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;touch-action:none';
  renderer.domElement.setAttribute('aria-label', operatorView ? '운영자 도시 3D 지도' : '지도 기반 침수 3D 장면과 독립 인물 비교');
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x172930, 500, 1100);
  const portrait = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(43, 1, .55, 4800);
  camera.position.copy(initialPosition);
  const humanCamera = new THREE.OrthographicCamera(-1, 1, 1.15, -1.15, 0.02, 30);
  humanCamera.position.set(-0.10, 0.96, 5);
  humanCamera.lookAt(-0.10, 0.96, 0);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(initialTarget);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.minDistance = 12;
  controls.maxDistance = 3200;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minPolarAngle = 0.13;
  controls.enablePan = true;
  controls.update();
  const navigation = createCameraNavigation(camera, controls, renderer.domElement, initialPosition, initialTarget, options.onNavigationChange);
  let citySky, citySun;
  for (const target of operatorView ? [scene] : [scene, portrait]) {
    const sky = new THREE.HemisphereLight(0xd4e6eb, 0x353321, 2.0);
    target.add(sky);
    const sun = new THREE.DirectionalLight(0xffe6b2, 2.7);
    sun.position.set(-80, 160, 90);
    target.add(sun);
    if (target === scene) { citySky = sky; citySun = sun; }
  }
  let ownInset = null;
  let releaseLayout;
  let statusLabel = null;
  let insetElement = options.insetElement;
  if (!operatorView && !insetElement) {
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    ownInset = document.createElement('div');
    ownInset.style.cssText = personInsetBox + 'container-type:inline-size;display:grid;grid-template-rows:auto minmax(0,1fr);pointer-events:none;border:1px solid #6c8689;border-radius:9px;overflow:hidden;';
    ownInset.setAttribute('aria-label', '독립 인물 수심 비교');
    container.appendChild(ownInset);
    releaseLayout = fitInsetToMap(container, ownInset);
    statusLabel = document.createElement('output');
    statusLabel.setAttribute('aria-live', 'polite');
    statusLabel.style.cssText = 'padding:2px 4px;background:#12262e;color:#eef7f4;font:700 clamp(13px,12cqi,15px)/1.2 system-ui,sans-serif;';
    statusLabel.textContent = '수심 자료 없음';
    insetElement = document.createElement('div');
    ownInset.append(statusLabel, insetElement);
  }
  const city = new THREE.Group();
  const extentGroup = new THREE.Group();
  const bands = operatorView ? createOperatorBands(extentGroup) : null;
  const districtLayer = operatorView ? createDistrictLayer(scene) : null;
  const pointWater = new THREE.Group();
  const portraitWater = new THREE.Group();
  scene.add(city, extentGroup, pointWater);
  portrait.add(portraitWater);
  const mapGroundMaterial = new THREE.MeshStandardMaterial({ color: 0x52676b, roughness: 1 });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), mapGroundMaterial);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.025;
  scene.add(ground);
  const grid = new THREE.GridHelper(1000, 40, 0x678583, 0x4c6869);
  grid.position.y = 0.012;
  grid.material.transparent = true;
  grid.material.opacity = 0.075;
  scene.add(grid);
  let satellite = null;
  let satelliteTexture = null;
  let satelliteReady = false;
  const marker = new THREE.Group();
  marker.visible = false;
  scene.add(marker);
  const haloMaterial = new THREE.MeshBasicMaterial({ color: 0xf8d767, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  const halo = new THREE.Mesh(new THREE.RingGeometry(7, 8.2, 64), haloMaterial);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = 0.07;
  halo.renderOrder = 50;
  marker.add(halo);
  const markerStem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(0, 105, 0)]),
    new THREE.LineDashedMaterial({ color: 0xf8d767, dashSize: 3, gapSize: 2, transparent: true, opacity: 0.65, depthTest: false, depthWrite: false }));
  markerStem.computeLineDistances();
  markerStem.renderOrder = 50;
  marker.add(markerStem);
  const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(3.6), new THREE.MeshBasicMaterial({ color: 0xffd267, depthTest: false, depthWrite: false }));
  beacon.position.y = 105;
  beacon.renderOrder = 51;
  marker.add(beacon);
  // The operator and compact family maps already carry a readable DOM value.
  // Keep the geographic beacon and stem without a second floating text panel.
  let pinLabel = null;
  if (!operatorView) {
    pinLabel=textSprite('선택 지점 · 지면 0m','#ffe6a4',340,56);
    pinLabel.position.set(0,113,0); pinLabel.scale.set(58,9.5,1);
    pinLabel.material.depthTest=false; pinLabel.renderOrder=52; marker.add(pinLabel);
  }
  const heightPickRanges = [];
  let buildingMesh = null;
  let roadsMaterial = null, streetFurniture = null;
  const streetOverlayMaterials = [];
  let cityInitialized = false, surface = null, atmosphere = null, parkMap = null;
  const oceanTime = { value:0 };
  const baseMapMix = { value:1 };
  const inundation = createInundation();
  const attachWater = (mat, kind) => operatorView ? mat : inundation.attach(mat, kind);
  let roadDomain = null;
  const gradeAt = (x, z) => surface ? surface.groundYAtWorld(x, z) : 0;
  function makeParkMap(bounds) {
    if (!bounds || !(options.groundAreas?.features?.length || options.greenspace?.features?.length || options.buildings?.features?.length)) return null;
    const canvas = document.createElement('canvas'); canvas.width=canvas.height=768;
    const ctx=canvas.getContext('2d');
    const [west,south,east,north]=bounds;
    const merc=lat=>Math.asinh(Math.tan(lat*DEG)), top=merc(north), span=top-merc(south);
    ctx.fillStyle='#c5b69d'; ctx.fillRect(0,0,canvas.width,canvas.height);
    function trace(rings) {
      ctx.beginPath();
      for(const ring of rings) {
        ring.forEach(([lon,lat],i)=>ctx[i?'lineTo':'moveTo']((lon-west)/(east-west)*canvas.width,(top-merc(lat))/span*canvas.height));
        ctx.closePath();
      }
    }
    // Draw all mapped surface polygons into the existing terrain texture once.
    // OSM holes remain open. The DEM mesh and the water/depth field keep their original coordinates.
    const layers = groundPaintLayers(options.groundAreas);
    const mapped = new Set();
    for (const {fill, features} of layers) {
      ctx.fillStyle = fill;
      for (const feature of features) {
        const {osm_type, osm_id} = feature.properties;
        if (osm_id != null) mapped.add(osm_type + '/' + osm_id);
        for (const rings of polygons(feature.geometry)) {
          trace(rings);
          ctx.fill('evenodd');
        }
      }
    }
    // Narrow footprint aprons are schematic. Elevated parts share their podium's ground finish.
    ctx.lineJoin='round';
    const metresPerPixel=(east-west)*DEG*R*Math.cos(origin.lat*DEG)/canvas.width;
    const aprons=['#d1c5aa','#c3b0a4','#d9c6ad','#babfba'];
    for(const item of options.buildings?.features || []) {
      if (item.properties?.part_parent) continue;
      for(const rings of polygons(item.geometry)) {
        const id=Number(item.properties?.osm_id)||0;
        const broad=item.properties?.display_roof_style==='frontage-service-roof';
        trace(rings); ctx.strokeStyle=broad?'#c6a184':aprons[Math.abs(id)%aprons.length];
        ctx.lineWidth=Math.min(18,(broad?13:6)/metresPerPixel);ctx.stroke();
      }
    }
    for(const item of options.greenspace?.features || []) for(const rings of polygons(item.geometry)) {
      // Enriched packs paint the named parks, pitches and planted areas in their mapped order.
      if (mapped.has(item.properties?.osm_type + '/' + item.properties?.osm_id)) continue;
      trace(rings);
      const wooded=/wood|forest/.test(item.properties?.natural || item.properties?.landuse || '');
      ctx.fillStyle=wooded?'#66865b':'#92a96b';ctx.fill('evenodd');
    }
    const tex=new THREE.CanvasTexture(canvas); tex.colorSpace=THREE.SRGBColorSpace;return tex;
  }
  function prepareLandscape() {
    if (options.terrain) {
      surface = createTerrainSurface({ grid: options.terrain, coast: options.coast, origin, uvBounds: options.satelliteBounds || options.terrain.bounds });
      if (surface) {
        scene.add(surface.group); ground.visible = grid.visible = false;
        parkMap = makeParkMap(options.satelliteBounds || options.terrain.bounds);
        applyTerrainBackground();
        surface.oceanMaterial.roughness=.63;
        shoreMaterial(surface.oceanMaterial,true,oceanTime,baseMapMix);
        shoreMaterial(surface.beachMaterial,false,oceanTime,baseMapMix);
        groundMaterial(surface.landMaterial,baseMapMix);
        attachWater(surface.landMaterial); attachWater(surface.beachMaterial);
      }
    }
    atmosphere = createCityAtmosphere({ scene, origin, hemisphere: citySky, sun: citySun,
      lampPositions: collectRoadLamps(options.roads, project, gradeAt) });
    atmosphere.setQuality(effectiveQuality);
    scene.fog.near = surface ? 950 : 500; scene.fog.far = surface ? 3000 : 1100;
  }
  function setSceneTime(instant) {
    if (instant === null) {
      atmosphere?.resetTime();
      return Boolean(atmosphere);
    }
    return atmosphere?.setTime(instant, operatorView ? origin : snapshot.point || origin) || false;
  }
  function applyTerrainBackground() {
    if (!surface) return;
    const photo = background === 'satellite' && satelliteReady;
    baseMapMix.value=photo?0:1;
    for (const [material, tint] of [[surface.landMaterial,0xaaa89e],[surface.beachMaterial,0xefd39d],[surface.oceanMaterial,0x307d89]]) {
      material.map = photo ? satelliteTexture : material===surface.landMaterial ? parkMap : null;
      material.color.setHex(material.map ? 0xffffff : tint);
      material.needsUpdate = true;
    }
  }

  function project(coordinate) {
    const base = origin || { lat: 0, lon: 0 };
    return new THREE.Vector2((coordinate[0] - base.lon) * DEG * R * Math.cos(base.lat * DEG), -(coordinate[1] - base.lat) * DEG * R);
  }
  function geographic(x, z) {
    const base = origin || { lat: 0, lon: 0 };
    return { lon: base.lon + x / (DEG * R * Math.cos(base.lat * DEG)), lat: base.lat - z / (DEG * R) };
  }
  function ringShape(rings) {
    if (!Array.isArray(rings) || !rings[0]?.length) return null;
    const paths = rings.map(ring => ring.map(project)).filter(ring => ring.length >= 3);
    if (!paths.length) return null;
    const toPath = (points, Path) => {
      const path = new Path();
      path.moveTo(points[0].x, -points[0].y);
      for (let i = 1; i < points.length; i++) path.lineTo(points[i].x, -points[i].y);
      path.closePath();
      return path;
    };
    const shape = toPath(paths[0], THREE.Shape);
    for (const hole of paths.slice(1)) shape.holes.push(toPath(hole, THREE.Path));
    return shape;
  }
  function polygons(geometry) {
    if (geometry?.type === 'Polygon') return [geometry.coordinates];
    if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
    return [];
  }
  function mergedMesh(geometries, material, target) {
    if (!geometries.length) return null;
    const merged = mergeGeometries(geometries, false);
    for (const geometry of geometries) geometry.dispose();
    const mesh = new THREE.Mesh(merged, material);
    target.add(mesh);
    return mesh;
  }
  function buildCity() {
    if (cityInitialized || !origin) return;
    cityInitialized = true;
    prepareLandscape();
    const geometries = [], roofDetails = [], plinthDetails = [], frameDetails = [], entryGlass = [], contactShadows = [];
    const roofFurniture = detailBatch(), windowPatterns = new Set();
    const facing = coastFacing(options.coast, project);
    const roofCounts = { roofEquipmentCount: 0, poolCount: 0, frontageRoofOsmId:null, frontageRoof:null };
    const finishCounts = {};
    const obstacles = [];
    const foundations = new Map();
    const wirePoints = [];
    const nearbyFeatures = new Set((options.buildings?.features || []).filter(f=>!f.properties?.part_parent).map(feature => {
      const points = polygons(feature.geometry).flatMap(rings => rings[0] || []).map(project);
      if (!points.length) return { feature, distance: Infinity };
      return { feature, distance: new THREE.Box2().setFromPoints(points).getCenter(new THREE.Vector2()).length() };
    }).filter(item => item.distance <= 90).sort((a, b) => a.distance - b.distance).slice(0, 7).map(item => item.feature));
    let detailedBuildingCount = 0, totalTriangles = 0, maximumHeight = 64;
    let buildingCount = 0, known = 0, estimated = 0, unknown = 0;
    const facadeCounts = { glass: 0, apartments: 0, retail: 0, mixed: 0, 'dark-glass-podium': 0 };
    function detailLayer(shape, bottom, thickness, target) {
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, steps: 1, curveSegments: 1 });
      geometry.rotateX(-Math.PI / 2); geometry.translate(0, bottom, 0);
      geometry.deleteAttribute('uv'); target.push(geometry);
    }
    function facadeType(props) {
      if (props.display_facade_style === 'dark-glass-podium') return 4;
      if (props.display_facade_style === 'coastal-curtain-wall') return 0;
      const use = [props.building, props['building:use'], props.tourism, props.shop, props.amenity].filter(Boolean).join(' ').toLowerCase();
      if (/hotel|office|commercial/.test(use)) return 0;
      if (/apartments|residential|dormitory/.test(use)) return 1;
      if (/retail|shop|supermarket|restaurant|cafe/.test(use)) return 2;
      return 3;
    }
    for (const feature of options.buildings?.features || []) {
      const props = feature.properties || {};
      const actualHeight = Number.parseFloat(props.height_m ?? props.height);
      const levels = Number.parseFloat(props.levels ?? props['building:levels']);
      const hasHeight = Number.isFinite(actualHeight) && actualHeight > 0 && actualHeight < 1000;
      const hasLevels = Number.isFinite(levels) && levels > 0 && levels < 200;
      const height = hasHeight ? actualHeight : hasLevels ? levels * 3 : 6;
      const podium = props.part_parent ? Math.min(height, Math.max(0, Number(props.podium_m) || 0)) : 0;
      if (podium >= height) continue;
      const floorCount = hasLevels ? Math.max(1, Math.round(levels)) : Math.max(1, Math.round(height / 3.2));
      const floorHeight = height / floorCount;
      const type = facadeType(props);
      const typeName = ['glass', 'apartments', 'retail', 'mixed', 'dark-glass-podium'][type];
      const profile = facadeProfile(feature, type, floorCount);
      const detailed = nearbyFeatures.has(feature);
      const plinthHeight = detailed ? Math.min(0.42, height * 0.055) : 0;
      const roofThickness = detailed ? Math.min(0.62, height * 0.055) : 0;
      const heightType = hasHeight ? 'provided' : hasLevels ? 'floors-assumed-3m' : 'unknown-assumed-6m';
      const finish=buildingFinish(props,profile.kind,floorCount,profile.seed);
      const wallColor=color(finish.wall),roofColor=color(finish.roof);
      let hasGeometry = false;
      for (const rings of polygons(feature.geometry)) {
        const shape = ringShape(rings);
        if (!shape) continue;
        const projected = rings.map(ring => ring.map(project));
        const outer = projected[0];
        const center = new THREE.Box2().setFromPoints(outer).getCenter(new THREE.Vector2());
        const overPin = containsXZ(0, 0, projected);
        const floor = overPin ? 0 : gradeAt(center.x, center.y);
        const cornerGrades = surface ? outer.map(p => gradeAt(p.x, p.y)).filter(Number.isFinite) : [0];
        if (floor === null && !cornerGrades.length) continue;
        const base = foundations.get(props.part_parent) ?? floor ?? cornerGrades[0];
        if (!props.part_parent && props.osm_id != null) foundations.set(props.osm_id, base);
        obstacles.push({ box:new THREE.Box2().setFromPoints(outer), rings:projected });
        const baseBottom = Math.min(base, ...cornerGrades) - (surface ? .18 : 0);
        const starts = [roofDetails.length, plinthDetails.length, frameDetails.length, entryGlass.length];
        const wireStart = wirePoints.length;
        const geometry = new THREE.ExtrudeGeometry(shape, { depth: height - podium - plinthHeight - roofThickness, bevelEnabled: false, steps: 1, curveSegments: 1 });
        geometry.rotateX(-Math.PI / 2); geometry.translate(0, 0.025 + podium + plinthHeight, 0);
        const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
        geometry.computeBoundingBox();
        const bounds = geometry.boundingBox;
        const colors = [], facadeUvs = [], facadeKinds = [], facadeSeeds = [];
        for (let i = 0; i < normals.count; i++) {
          const roof = Math.abs(normals.getY(i)) > 0.6;
          const c = roof ? roofColor : wallColor;
          colors.push(c.r, c.g, c.b);
          // Repeated modules cover the whole supplied height, including distant upper storeys.
          const zAxis = Math.abs(normals.getX(i)) > Math.abs(normals.getZ(i));
          const axisPosition = zAxis ? positions.getZ(i) : positions.getX(i);
          const horizontal = normals.getZ(i)*positions.getX(i)-normals.getX(i)*positions.getZ(i);
          const axis = zAxis ? 'z' : 'x';
          const fractionAcross = (axisPosition - bounds.min[axis]) / Math.max(0.01, bounds.max[axis] - bounds.min[axis]);
          const elevation = positions.getY(i) - 0.025;
          facadeUvs.push(horizontal / profile.bayWidth, elevation / floorHeight, fractionAcross, elevation / height);
          facadeKinds.push(roof ? -1 : profile.kind);
          facadeSeeds.push(profile.seed);
        }
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
        geometry.setAttribute('facadeUv', new THREE.Float32BufferAttribute(facadeUvs, 4));
        geometry.setAttribute('facadeKind', new THREE.Float32BufferAttribute(facadeKinds, 1));
        geometry.setAttribute('facadeSeed', new THREE.Float32BufferAttribute(facadeSeeds, 1));
        geometry.setAttribute('facadeFinish',new THREE.Float32BufferAttribute(new Float32Array(normals.count).fill(finish.group),1));
        windowPatterns.add(profile.name);
        const triangleCount = positions.count / 3;
        heightPickRanges.push({ from: totalTriangles, to: totalTriangles + triangleCount,
          properties: { ...props, display_height_m: height, display_height_source: heightType,
            display_facade_type: typeName, display_facade_source: props.display_facade_source || (type === 4 ? 'caller-visual-reference' : 'visual-assumption-from-use-and-height'),
            display_detail_source: detailed ? 'modern-material-layers-not-surveyed' : 'procedural-facade-not-surveyed' } });
        totalTriangles += triangleCount; geometries.push(geometry);
        // Keep the roof level while the foot of the facade meets the lowest corner.
        geometry.translate(0, base, 0);
        if (!detailed && surface) {
          for (let i=0; i<positions.count; i++) if (positions.getY(i) < base + .04) positions.setY(i, baseBottom);
        }
        const shadow = new THREE.ShapeGeometry(shape);
        shadow.rotateX(-Math.PI / 2);
        shadow.translate(-center.x, 0, -center.y); shadow.scale(1.025, 1, 1.025);
        shadow.translate(center.x + 0.35, 0.004, center.y + 0.5);
        const shadowPos = shadow.getAttribute('position');
        if (surface) for (let i=0; i<shadowPos.count; i++) shadowPos.setY(i, (gradeAt(shadowPos.getX(i),shadowPos.getZ(i)) ?? base)+.012);
        contactShadows.push(shadow);
        if (detailed) {
          // The footprint and its holes are retained; these are visual architectural assumptions.
          detailLayer(shape, 0.025, plinthHeight, plinthDetails);
          detailLayer(shape, height - roofThickness + 0.025, Math.min(0.18, roofThickness * 0.5), roofDetails);
          for (const floor of [1, Math.min(floorCount - 1, Math.max(2, Math.round(floorCount * 0.55)))]) {
            const y = Math.min(height - roofThickness - 0.3, floor * floorHeight);
            if (y > 0.6) detailLayer(shape, y, Math.min(0.15, height * 0.012), frameDetails);
          }
          const localRings = projected;
          const insideBuilding = point => containsXZ(point.x, point.y, localRings);
          const parapetBottom = height - roofThickness + Math.min(0.18, roofThickness * 0.5) + 0.025;
          const parapetHeight = height + 0.025 - parapetBottom;
          for (const ring of localRings) for (let i = 1; i < ring.length; i++) {
            const a = ring[i - 1], b = ring[i], length = a.distanceTo(b);
            if (length < 0.8) continue;
            const direction = b.clone().sub(a).divideScalar(length);
            const normal = new THREE.Vector2(-direction.y, direction.x);
            const midpoint = a.clone().add(b).multiplyScalar(0.5);
            if (!insideBuilding(midpoint.clone().addScaledVector(normal, 0.18))) normal.negate();
            const start = a.clone().addScaledVector(direction, 0.25), end = b.clone().addScaledVector(direction, -0.25);
            const quad = [start.clone().addScaledVector(normal, 0.04), end.clone().addScaledVector(normal, 0.04), end.clone().addScaledVector(normal, 0.24), start.clone().addScaledVector(normal, 0.24)];
            if (!quad.every(insideBuilding)) continue;
            const parapet = new THREE.Shape();
            parapet.moveTo(quad[0].x, -quad[0].y);
            for (const point of quad.slice(1)) parapet.lineTo(point.x, -point.y);
            parapet.closePath();
            detailLayer(parapet, parapetBottom, parapetHeight, roofDetails);
          }
        }
        // Only the caller-marked reference tower receives the documented pool.
        // Generic neighbouring roofs receive illustrative service plant within their own footprints.
        const poolPlan=referencePoolPlan(projected,props,overPin,facing);
        if (poolPlan) {
          addPoolDeck(roofFurniture, poolPlan, base + height + .03); roofCounts.poolCount++;
        } else if (props.display_roof_style==='frontage-service-roof') {
          const result=addFrontageRoof(roofFurniture,projected,base+height+.035);
          if(result) {
            roofCounts.frontageRoofOsmId=props.osm_id??null;
            roofCounts.frontageRoof=result;
            roofCounts.roofEquipmentCount+=result.machineRooms;
          }
        } else if (detailed || (center.lengthSq() < 340*340 && (floorCount >= 6 || profile.seed < .24))) {
          const plan = roofPlacement(projected, new THREE.Vector2(Math.cos(profile.seed*6.28), Math.sin(profile.seed*6.28)),
            floorCount >= 6 ? 6.1 : 3.3, floorCount >= 6 ? 3.35 : 2);
          if (plan) { addServicePlant(roofFurniture, plan, base + height + .035, floorCount >= 6); roofCounts.roofEquipmentCount++; }
        }
        for (let i = 1; i < outer.length; i++) {
          const a = outer[i - 1], b = outer[i];
          wirePoints.push(new THREE.Vector3(a.x, height + 0.06, a.y), new THREE.Vector3(b.x, height + 0.06, b.y));
          if (!detailed) continue;
          const length = a.distanceTo(b);
          if (length < 4) continue;
          const dx = (b.x - a.x) / length, dz = (b.y - a.y) / length;
          const slots = Math.min(10, Math.max(1, Math.floor(length / (type === 0 ? 4 : 5))));
          for (let slot = 1; slot < slots; slot++) {
            const t = slot / slots, x = a.x + (b.x - a.x) * t, z = a.y + (b.y - a.y) * t;
            const outward = new THREE.Vector2(x - center.x, z - center.y).normalize().multiplyScalar(0.045);
            const y0 = plinthHeight + 0.08, y1 = Math.min(height - roofThickness, type === 2 ? floorHeight * 1.05 : height);
            const p = [
              x - dx * 0.035 + outward.x, y0, z - dz * 0.035 + outward.y,
              x + dx * 0.035 + outward.x, y0, z + dz * 0.035 + outward.y,
              x + dx * 0.035 + outward.x, y1, z + dz * 0.035 + outward.y,
              x - dx * 0.035 + outward.x, y1, z - dz * 0.035 + outward.y
            ];
            const mullion = new THREE.BufferGeometry();
            mullion.setAttribute('position', new THREE.Float32BufferAttribute([...p.slice(0, 9), ...p.slice(0, 3), ...p.slice(6, 12)], 3));
            mullion.computeVertexNormals(); frameDetails.push(mullion);
          }
        }
        if (detailed && type === 4) {
          // A caller-styled glazed podium gets a street-facing, human-scale entrance.
          // The opening and canopy are diagrammatic facade details.
          let street = null, nearest = Infinity;
          for (const feature of options.roads?.features || []) {
            const g=feature.geometry, lines=g?.type==='LineString'?[g.coordinates]:g?.type==='MultiLineString'?g.coordinates:[];
            for (const line of lines) for (let i=1;i<line.length;i++) {
              const a=project(line[i-1]), b=project(line[i]);
              const v=b.clone().sub(a), t=THREE.MathUtils.clamp(center.clone().sub(a).dot(v)/Math.max(.01,v.lengthSq()),0,1);
              const candidate=a.addScaledVector(v,t), dist=candidate.distanceToSquared(center);
              if(dist<nearest) { nearest=dist; street=candidate; }
            }
          }
          let entrance=null, topScore=-Infinity;
          for(let i=1;street && i<outer.length;i++) {
            const a=outer[i-1], b=outer[i], tangent=b.clone().sub(a), length=tangent.length();
            if(length<6) continue;
            tangent.divideScalar(length);
            const mid=a.clone().lerp(b,.5), normal=new THREE.Vector2(-tangent.y,tangent.x);
            if(containsXZ(mid.x+normal.x*.2,mid.y+normal.y*.2,projected)) normal.negate();
            const toRoad=street.clone().sub(mid), dist=toRoad.length();
            const score=normal.dot(toRoad.normalize())*56 + Math.min(22,length) - dist;
            if(score>topScore) {topScore=score;entrance={tangent,normal,mid,width:Math.min(7.6,length*.72)};}
          }
          if(entrance) {
            const {tangent,normal,mid,width}=entrance;
            const part=(span,h,depth,along,y,offset,batch)=>{
              const g=new THREE.BoxGeometry(span,h,depth).toNonIndexed();
              g.rotateY(-Math.atan2(tangent.y,tangent.x));
              g.translate(mid.x+tangent.x*along+normal.x*offset,y,mid.y+tangent.y*along+normal.y*offset);
              g.deleteAttribute('uv');batch.push(g);
            };
            part(width,.22,1.85,0,3.18,.90,roofDetails);
            part(width,.08,.075,0,3.23,1.82,frameDetails);
            part(width*.71,2.56,.12,0,1.34,.14,entryGlass);
            for(const along of [-.34,-.18,0,.18,.34]) part(.078,2.56,.09,width*along,1.34,.235,frameDetails);
            part(width*.70,.07,.09,0,2.18,.235,frameDetails);
            for(const side of [-1,1]) {
              part(.075,.54,.13,side*.15,1.11,.31,frameDetails);
              part(.13,3.07,.13,side*width*.44,1.535,1.52,frameDetails);
            }
            part(width+.6,.11,2.20,0,.075,1.05,plinthDetails);
          }
        }
        [roofDetails, plinthDetails, frameDetails, entryGlass].forEach((batch, b) => {
          for (let j=starts[b]; j<batch.length; j++) {
            batch[j].translate(0, base, 0);
            if(b===0) {
              const n=batch[j].getAttribute('position').count;
              const tint=new THREE.BufferAttribute(new Float32Array(n*3),3);
              for(let v=0;v<n;v++)tint.setXYZ(v,roofColor.r,roofColor.g,roofColor.b);
              batch[j].setAttribute('color',tint);
            }
          }
        });
        if (detailed && baseBottom < base) detailLayer(shape, baseBottom, base-baseBottom+.027, plinthDetails);
        for (let j=wireStart; j<wirePoints.length; j++) wirePoints[j].y += base;
        if (overPin) maximumHeight = Math.max(maximumHeight, height);
        hasGeometry = true;
      }
      if (hasGeometry) {
        buildingCount++; facadeCounts[typeName]++;
        finishCounts[finish.name]=(finishCounts[finish.name]??0)+1;
        if (detailed) detailedBuildingCount++;
        if (hasHeight) known++; else if (hasLevels) estimated++; else unknown++;
      }
    }
    const facadeMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.67, metalness: 0.08 });
    facadeMaterial.customProgramCacheKey = () => 'coastal-city-facade-finishes-v2';
    facadeMaterial.onBeforeCompile = shader => { paintFacades(shader); applyNightWindows(shader, atmosphere.nightMix); };
    if (surface) attachWater(facadeMaterial,'wall');
    buildingMesh = mergedMesh(geometries, facadeMaterial, city);
    const rooftop = roofFurniture.finish();
    if (rooftop) city.add(new THREE.Mesh(rooftop, new THREE.MeshStandardMaterial({vertexColors:true,roughness:.69,metalness:.06})));
    mergedMesh(roofDetails, new THREE.MeshStandardMaterial({ vertexColors:true, roughness: 0.86, metalness: 0.06 }), city);
    mergedMesh(plinthDetails, attachWater(new THREE.MeshStandardMaterial({ color: 0x85989b, roughness: 0.95 }),'wall'), city);
    mergedMesh(frameDetails, new THREE.MeshStandardMaterial({ color: 0x9aafb5, roughness: 0.65, metalness: 0.16, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }), city);
    mergedMesh(entryGlass, attachWater(new THREE.MeshStandardMaterial({color:0x305566,roughness:.31,metalness:.20}),'wall'),city);
    mergedMesh(contactShadows, new THREE.MeshBasicMaterial({ color: 0x0f252e, transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide }), city);
    if (wirePoints.length) city.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(wirePoints), new THREE.LineBasicMaterial({ color: 0xc5d6d6, transparent: true, opacity: 0.26 })));
    const roadGeometries = [], curbGeometries = [], pathGeometries = [], markings = [], streetSites = [];
    function strip(a, b, width, y, target) {
      const length = a.distanceTo(b);
      if (length < 0.01) return;
      const normal = new THREE.Vector2(-(b.y - a.y), b.x - a.x).multiplyScalar(width / (2 * length));
      const steps = surface ? Math.ceil(length / 6) : 1;
      const corners = t => {
        const x=a.x+(b.x-a.x)*t, z=a.y+(b.y-a.y)*t;
        return [1,-1].map(sign => {
          const px=x+normal.x*sign, pz=z+normal.y*sign;
          const g=gradeAt(px,pz);
          return g===null ? null : [px,g+y+(surface ? .07 : 0),pz];
        });
      };
      let last=corners(0);
      for(let k=1;k<=steps;k++) {
        const next=corners(k/steps);
        if(last.every(Boolean) && next.every(Boolean)) target.push(...last[0],...last[1],...next[1],...last[0],...next[1],...next[0]);
        last=next;
      }
    }
    function addRoadLayer(vertices, material) {
      if (!vertices.length) { material.dispose(); return null; }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
      geometry.computeVertexNormals();
      const mesh = new THREE.Mesh(geometry,surface ? attachWater(material,'pavement') : material);
      city.add(mesh); return mesh;
    }
    for (const feature of options.roads?.features || []) {
      const sets = feature.geometry?.type === 'LineString' ? [feature.geometry.coordinates] : feature.geometry?.type === 'MultiLineString' ? feature.geometry.coordinates : [];
      const properties = feature.properties || {};
      const highway = properties.highway || '';
      const finish = streetSurface(properties);
      if (finish === 'underground') continue;
      const {walk, main, width, curb, markings:paint} = streetProfile(properties);
      for (const coordinates of sets) {
        const points = coordinates.map(project);
        let phase = 0;
        let toTree = 8;
        for (let i = 1; i < points.length; i++) {
          const a=points[i-1], b=points[i], length=a.distanceTo(b);
          if (length<0.01) continue;
          if (finish === 'crossing') {
            // The source line runs in the pedestrian's direction. Space transverse
            // bars continuously along it, including a split at a traffic island.
            const direction = b.clone().sub(a).divideScalar(length);
            for (let offset=phase; offset<length; offset+=1.05) {
              strip(a.clone().addScaledVector(direction,offset), a.clone().addScaledVector(direction,Math.min(length,offset+.55)),
                width, .042, markings);
            }
            phase=(phase-length%1.05+1.05)%1.05;
            continue;
          }
          strip(a,b,width+curb,0.014,curbGeometries);
          strip(a,b,width,0.022,walk || finish==='paved'?pathGeometries:roadGeometries);
          if ((main || /^(footway|pedestrian|residential)$/.test(highway)) && Math.min(a.length(),b.length())<660) {
            const angle=Math.atan2(b.y-a.y,b.x-a.x), dx=Math.cos(angle), dz=Math.sin(angle);
            for (;toTree<length;toTree+=main?22:32) {
              const offset=width*.5+(walk?.75:curb*.27);
              streetSites.push({x:a.x+dx*toTree-dz*offset,z:a.y+dz*toTree+dx*offset,angle,walk,bench:walk||main});
            }
            toTree-=length;
          }
          if (paint && length>4 && Math.min(a.length(),b.length()) < 450) {
            const direction=b.clone().sub(a).divideScalar(length);
            for (let offset=phase;offset<length;offset+=8) {
              const end=Math.min(length,offset+3.7);
              if(end-offset<0.3)continue;
              strip(a.clone().addScaledVector(direction,offset),a.clone().addScaledVector(direction,end),0.15,0.032,markings);
            }
            phase=(phase-length%8+8)%8;
          }
        }
      }
    }
    // Paint cartographic layers in order while letting opaque buildings occlude them.
    // Depth writes between nearly coplanar road strips would flicker at city scale.
    roadsMaterial = pavementMaterial(new THREE.MeshStandardMaterial({ roughness:.94, color: 0x51575a, transparent: true, opacity: background==='satellite'?0.40:0.96, side: THREE.DoubleSide, depthWrite: false }),false);
    const pavement = addRoadLayer(roadGeometries, roadsMaterial);
    if (pavement) pavement.renderOrder = 1.2;
    for (const [geometryList, tint, opacity, order] of [[curbGeometries, 0xc8bcaa, 0.96, 1.1], [pathGeometries, 0xb68f77, 0.96, 1.3], [markings, 0xe5d49c, 0.83, 1.4]]) {
      const mat = new THREE.MeshStandardMaterial({ roughness:.95, color: tint, transparent: true, opacity: background === 'satellite' ? opacity * 0.32 : opacity, side: THREE.DoubleSide, depthWrite: false });
      if (geometryList!==markings) pavementMaterial(mat,true);
      mat.userData.mapOpacity = opacity;
      streetOverlayMaterials.push(mat);
      const overlay = addRoadLayer(geometryList, mat);
      if (overlay) overlay.renderOrder = order;
    }
    streetFurniture=buildStreetscape(options.greenspace,project,gradeAt,obstacles,streetSites,surface?.shoreDistanceAtWorld);
    if (streetFurniture) { city.add(streetFurniture.group); streetFurniture.setQuality(effectiveQuality); }
    const markerHeight = Math.max(76, maximumHeight + 12);
    markerStem.geometry.dispose();
    markerStem.geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0,0.1,0),new THREE.Vector3(0,markerHeight,0)]);
    markerStem.computeLineDistances(); beacon.position.y=markerHeight;
    if (pinLabel) pinLabel.position.y=markerHeight+8;
    stats={...stats,buildingCount,heightKnownCount:known,estimatedHeightCount:estimated,unknownHeightCount:unknown,
      detailedBuildingCount,detailBatchCount:[roofDetails,plinthDetails,frameDetails].filter(batch=>batch.length>0).length,
      facadeTypeCounts:facadeCounts,facadeMethod:'full-height-procedural-modules',streetDetailAssumption:true,
      cityAppearance:{windowPatterns:windowPatterns.size, windowPatternNames:[...windowPatterns], finishCounts, ...roofCounts,
        treeCount:streetFurniture?.treeCount??0, benchCount:streetFurniture?.benchCount??0,
        detailSource:'reference-led-visual-approximation'}};
    loadSatellite();
  }

  function loadSatellite() {
    if (!options.satelliteUrl || !Array.isArray(options.satelliteBounds) || satelliteTexture) return;
    const [west, south, east, north] = options.satelliteBounds;
    const southwest = project([west, south]), northeast = project([east, north]);
    const width = northeast.x - southwest.x, depth = southwest.y - northeast.y;
    if (!(width > 0 && depth > 0)) return;
    satelliteTexture = new THREE.TextureLoader().load(options.satelliteUrl, () => {
      if (disposed) { satelliteTexture.dispose(); return; }
      satelliteTexture.colorSpace = THREE.SRGBColorSpace;
      satelliteReady = true;
      if (surface) { applyTerrainBackground(); return; }
      satellite.visible = background === 'satellite';
      ground.visible = !satellite.visible;
    }, undefined, error => options.onError?.({ type: 'satellite', message: '위성 배경을 불러오지 못했습니다.', error }));
    satelliteTexture.colorSpace = THREE.SRGBColorSpace;
    satelliteTexture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    if (surface) return;
    satellite = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshBasicMaterial({ map: satelliteTexture, color: 0xffffff }));
    satellite.rotation.x = -Math.PI / 2;
    satellite.position.set((southwest.x + northeast.x) / 2, -0.015, (southwest.y + northeast.y) / 2);
    satellite.visible = false;
    scene.add(satellite);
  }

  // A purpose-built standing figure: separate clothing, skin and shoe materials.
  let personModelKind = 'procedural';
  let personModelStatus = options.personModelUrl ? 'loading' : 'not-requested';
  let personSourceHeightM = null;
  let personModelBounds = null;
  let personModelError = null;
  let personAssetRoots = null;
  let portraitFitKey = '';
  const person = new THREE.Group();
  function prepareStandingPortrait() {
    const material = {
      coat: new THREE.MeshStandardMaterial({ color: 0xd5a53f, roughness: 0.9 }),
      seams: new THREE.MeshStandardMaterial({ color: 0x9c7131, roughness: 0.95 }),
      pants: new THREE.MeshStandardMaterial({ color: 0x293d48, roughness: 0.93 }),
      skin: new THREE.MeshStandardMaterial({ color: 0xe2b190, roughness: 0.85 }),
      shoes: new THREE.MeshStandardMaterial({ color: 0x1b272c, roughness: 0.85 }),
      hair: new THREE.MeshStandardMaterial({ color: 0x313131, roughness: 1 }),
      eyes: new THREE.MeshBasicMaterial({ color: 0x182326 })
    };
    const primitiveCache = new Map();
    function primitive(kind, args) {
      const key = kind + JSON.stringify(args);
      if (!primitiveCache.has(key)) primitiveCache.set(key, new THREE[kind](...args));
      return primitiveCache.get(key);
    }
    function body(kind, args, mat, position, rotation = [0, 0, 0]) {
      const mesh = new THREE.Mesh(primitive(kind, args), mat);
      mesh.position.set(...position);
      mesh.rotation.set(...rotation);
      person.add(mesh);
      return mesh;
    }
    body('CylinderGeometry', [0.165, 0.145, 0.40, 12], material.coat, [0, 1.20, 0]);
    body('BoxGeometry', [0.28, 0.16, 0.18], material.pants, [0, 0.93, 0]);
    body('CylinderGeometry', [0.055, 0.055, 0.085, 10], material.skin, [0, 1.445, 0]);
    body('SphereGeometry', [0.112, 16, 12], material.skin, [0, 1.58, 0]);
    body('SphereGeometry', [0.115, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.48], material.hair, [0, 1.585, 0]);
    body('BoxGeometry', [0.025, 0.03, 0.02], material.skin, [0, 1.57, 0.112]);
    for (const side of [-1, 1]) {
      body('CylinderGeometry', [0.072, 0.06, 0.41, 10], material.pants, [side * 0.085, 0.68, 0], [0, 0, side * 0.035]);
      body('CylinderGeometry', [0.06, 0.045, 0.40, 10], material.pants, [side * 0.10, 0.275, 0.006]);
      body('BoxGeometry', [0.125, 0.085, 0.245], material.shoes, [side * 0.105, 0.043, 0.055]);
      body('CylinderGeometry', [0.064, 0.048, 0.32, 10], material.coat, [side * 0.226, 1.245, 0], [0, 0, side * 0.16]);
      body('CylinderGeometry', [0.048, 0.041, 0.29, 10], material.coat, [side * 0.265, 0.958, 0.025], [-0.05, 0, side * 0.07]);
      body('SphereGeometry', [0.05, 10, 8], material.skin, [side * 0.276, 0.782, 0.033]);
      body('SphereGeometry', [0.009, 8, 6], material.eyes, [side * 0.037, 1.596, 0.106]);
      body('BoxGeometry', [0.058, 0.068, 0.008], material.seams, [side * 0.076, 1.13, 0.144]);
    }
    body('BoxGeometry', [0.014, 0.35, 0.008], material.seams, [0, 1.21, 0.163]);
    for (const side of [-1,1]) body('BoxGeometry', [.039,.007,.009], material.hair, [side*.037,1.619,.108]).name='Brow'+side;
    body('SphereGeometry',[.018,8,6],material.hair,[0,1.528,.105]).name='Mouth';
    person.children.at(-1).scale.set(1,.17,.33);
    portrait.add(person);
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.67, 0.72, 0.055, 64), new THREE.MeshStandardMaterial({ color: 0x3e5559, roughness: 0.95 }));
    plinth.position.y = -0.031;
    portrait.add(plinth);
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(4.5, 3), new THREE.MeshBasicMaterial({ color: 0x162b33 }));
    backdrop.position.set(0, 1.1, -0.65);
    portrait.add(backdrop);
    addPortraitRuler(portrait, 0, 20);
  }
  function addPortraitRuler(group, firstTick, lastTick) {
    const lines = [new THREE.Vector3(-.42, Math.max(0, firstTick-1)/10, .2), new THREE.Vector3(-.42, lastTick/10, .2)];
    for (let tick = firstTick; tick <= lastTick; tick++) {
      const y = tick / 10, major = tick % 5 === 0;
      lines.push(new THREE.Vector3(-.42, y, .2), new THREE.Vector3(major ? -.54 : -.48, y, .2));
      if (major) {
        const label = textSprite(tick * 10 + ' cm', '#d7e9ea', 180, 60);
        label.position.set(-.69, y, .2);
        label.scale.set(.44, .16, 1);
        group.add(label);
      }
    }
    group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines), new THREE.LineBasicMaterial({color:0xacc6ca})));
  }
  if (!operatorView) prepareStandingPortrait();
  const response = createDepthResponse(person);

  const rainGeometry = new THREE.InstancedBufferGeometry();
  rainGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.05, 0, 0, 0.05, -2.3, 0], 3));
  const drops = new Float32Array(6000 * 3);
  for (let i = 0; i < drops.length; i += 3) {
    drops[i] = (Math.random() - 0.5) * 600;
    drops[i + 1] = Math.random() * 110;
    drops[i + 2] = (Math.random() - 0.5) * 600;
  }
  rainGeometry.setAttribute('aOffset', new THREE.InstancedBufferAttribute(drops, 3));
  rainGeometry.instanceCount = 0;
  const rainMaterial = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uOpacity: { value: 0.3 } },
    vertexShader: 'attribute vec3 aOffset; uniform float uTime; void main(){vec3 p=position+aOffset; p.y=position.y+mod(aOffset.y-uTime*35.0,110.0); p.x+=mod(uTime*0.6,8.0);gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);}',
    fragmentShader: 'uniform float uOpacity; void main(){gl_FragColor=vec4(0.68,0.84,0.90,uOpacity);}',
    transparent: true, depthWrite: false
  });
  const rain = new THREE.LineSegments(rainGeometry, rainMaterial);
  rain.frustumCulled = false;
  rain.visible = false;
  scene.add(rain);

  function textSprite(text, fill, width, height, contrast=false) {
    const canvas = document.createElement('canvas');
    const scale=Math.min(2,window.devicePixelRatio || 1);
    canvas.width = Math.ceil(width*scale); canvas.height = Math.ceil(height*scale);
    const context = canvas.getContext('2d');context.scale(scale,scale);
    context.clearRect(0, 0, width, height);
    context.font = '500 ' + Math.floor(height * 0.55) + 'px system-ui,sans-serif';
    context.textAlign = 'center'; context.textBaseline = 'middle';
    if(contrast) {
      const box=Math.min(width,Math.ceil(context.measureText(text).width+height*.60));
      context.fillStyle='rgba(11,34,40,.92)';context.fillRect((width-box)/2,3,box,height-6);
    }
    context.fillStyle = fill; context.fillText(text, width / 2, height / 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
  }
  function loadPersonModel() {
    if (!options.personModelUrl) return;
    const fail = error => {
      if (disposed) return;
      personModelStatus = 'failed';
      personModelError = error?.message || 'Model loading failed.';
      person.visible = true;
      options.onError?.({ type: 'person-model', message: '인물 모델을 불러오지 못해 기본 인물을 표시합니다.', error });
    };
    try {
      new GLTFLoader().load(options.personModelUrl, gltf => {
        const assetRoots = [...new Set([gltf.scene, ...(gltf.scenes || [])].filter(Boolean))];
        if (disposed) { disposeTree(assetRoots); return; }
        const wrapper = new THREE.Group();
        try {
          if (!gltf.scene) throw new TypeError('The model contains no scene.');
          wrapper.add(gltf.scene);
          wrapper.updateMatrixWorld(true);
          wrapper.traverse(object => { if (object.isSkinnedMesh) object.skeleton.update(); });
          const sourceBox = new THREE.Box3().setFromObject(wrapper, true);
          const sourceSize = sourceBox.getSize(new THREE.Vector3());
          if (sourceBox.isEmpty() || !finite(sourceSize.y) || sourceSize.y <= 0.000001) throw new RangeError('The model has no finite standing height.');
          wrapper.scale.setScalar(1.7 / sourceSize.y);
          wrapper.updateMatrixWorld(true);
          const scaledBox = new THREE.Box3().setFromObject(wrapper, true);
          const center = scaledBox.getCenter(new THREE.Vector3());
          wrapper.position.set(-center.x, -scaledBox.min.y, -center.z);
          wrapper.updateMatrixWorld(true);
          const finalBox = new THREE.Box3().setFromObject(wrapper, true);
          personModelBounds = { min: finalBox.min.toArray(), max: finalBox.max.toArray(), size: finalBox.getSize(new THREE.Vector3()).toArray() };
          personSourceHeightM = sourceSize.y;
          personAssetRoots = assetRoots;
          person.visible = false;
          portrait.add(wrapper);
          response.attach(wrapper);
          personModelKind = 'gltf';
          personModelStatus = 'loaded';
          personModelError = null;
          portraitFitKey = '';
          // Animation clips are intentionally never attached to an AnimationMixer.
        } catch (error) {
          disposeTree(assetRoots);
          fail(error);
        }
      }, undefined, fail);
    } catch (error) { fail(error); }
  }
  function disposeTree(object) {
    const geometries = new Set(), materials = new Set(), textures = new Set();
    for (const root of Array.isArray(object) ? object : [object]) root.traverse(item => {
      if (item.geometry) geometries.add(item.geometry);
      if (item.skeleton?.boneTexture) textures.add(item.skeleton.boneTexture);
      for (const mat of Array.isArray(item.material) ? item.material : item.material ? [item.material] : []) {
        materials.add(mat);
        for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
      }
    });
    for (const geometry of geometries) geometry.dispose();
    const closedImages = new Set();
    for (const texture of textures) {
      texture.dispose();
      const image = texture.source?.data;
      for (const data of Array.isArray(image) ? image : [image]) {
        if (typeof data?.close === 'function' && !closedImages.has(data)) {
          closedImages.add(data);
          try { data.close(); } catch { /* A shared decoded image may already be closed. */ }
        }
      }
    }
    for (const mat of materials) mat.dispose();
  }
  function emptyGroup(group) {
    for (const child of [...group.children]) { disposeTree(child); group.remove(child); }
  }
  function waterPlane(width, depth, height, opacity, tint = 0x3aa6bf) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2; mesh.position.y = height;
    mesh.renderOrder = 5;
    return mesh;
  }
  function showDepth() {
    emptyGroup(portraitWater); emptyGroup(pointWater);
    const range = snapshot.depthState === 'range_only' ? snapshot.depthRangeM :
      snapshot.depthState === 'estimated' && snapshot.depthM > 0 ? [snapshot.depthM, snapshot.depthM] : null;
    const wantedTop=Math.max(2,(range?.[1] || 0)+.18);
    if(wantedTop!==portraitTop){portraitTop=wantedTop;portraitFitKey='';}
    const text = portraitReading(snapshot);
    if (statusLabel) {
      if (statusLabel.textContent !== text) statusLabel.textContent = text;
    } else {
      // A caller-provided transparent slot retains its own DOM and box.
      const label = textSprite(text, '#eef7f4', 330, 64);
      label.position.set(-.10, portraitTop, .42);
      label.scale.set(1.18, .22, 1);
      label.material.depthTest = false;
      label.renderOrder = 22;
      portraitWater.add(label);
    }
    if (!range) return;
    const [lower, upper] = range;
    if (upper <= 0) return;
    const fillTint=depthColorCm(upper*100);
    const values = lower === upper ? [upper] : [lower, upper];
    for (const value of values) {
      const surface = waterPlane(2.7, 1.6, value, 0.48,fillTint);
      portraitWater.add(surface);
      const edge = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1.1, value, 0.68), new THREE.Vector3(1.1, value, 0.68)]),
        new THREE.LineBasicMaterial({ color: 0xc8e6ff, depthTest: false }));
      edge.renderOrder = 20;
      portraitWater.add(edge);
    }
    const fillBottom = snapshot.depthState === 'range_only' ? lower : 0;
    if (upper > fillBottom) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(2.7, upper - fillBottom, 1.55),
        new THREE.MeshBasicMaterial({ color:fillTint, transparent: true, opacity: snapshot.depthState === 'range_only' ? 0.20 : 0.14, depthWrite: false, side: THREE.DoubleSide }));
      band.position.y = (upper + fillBottom) / 2;
      portraitWater.add(band);
    }
    if (upper > 2) addPortraitRuler(portraitWater, 21, Math.floor(Math.min(upper + .1, 20) * 10));
    if (surface) return;
    const local = snapshot.point ? project([snapshot.point.lon, snapshot.point.lat]) : new THREE.Vector2();
    for (const value of values) {
      const circle = new THREE.Mesh(new THREE.CircleGeometry(11, 48), new THREE.MeshBasicMaterial({ color:fillTint, transparent: true, opacity: 0.38, side: THREE.DoubleSide, depthWrite: false }));
      circle.rotation.x = -Math.PI / 2; circle.position.set(local.x, value + 0.03, local.y);
      pointWater.add(circle);
    }
  }
  function showExtent(extent, source, roadStep) {
    fieldRevision++;
    emptyGroup(extentGroup);
    if (bands) { bands.update(extent,surface); return; }
    if (surface) {
      const point = project([source.point.lon, source.point.lat]);
      if(roadStep && !roadDomain)roadDomain=createRoadDomain(options.roadDomain,gradeAt);
      const field=roadStep && roadDomain ? roadDomain.frame(roadStep) : null;
      if(roadStep)source.extentState=field?.known?(field.wetCells?'available':'empty'):'unavailable';
      inundation.update(extent?.features, project, gradeAt, point, source, extentGroup,field);
      return;
    }
    if (!extent || !Array.isArray(extent.features)) return;
    for (const feature of extent.features) {
      const depths = feature.properties?.depth_range_m;
      if (!Array.isArray(depths) || depths.length!==2 || !depths.every(finite) || depths[0]<0 || depths[1]<depths[0]) continue;
      const [lower,upper]=depths;
      const tint=depthColorCm(upper*100);
      for (const rings of polygons(feature.geometry)) {
        const shape = ringShape(rings);
        if (!shape) continue;
        const geometry = new THREE.ShapeGeometry(shape);
        geometry.rotateX(-Math.PI / 2);
        const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: 0.49, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
        mesh.position.y = 0.09;
        mesh.renderOrder = 3;
        extentGroup.add(mesh);
        // Height bounds remain bounds; no midpoint is presented as a predicted water level.
        for (const boundary of lower === upper ? [upper] : [lower, upper]) {
          const points = rings[0].map(coordinate => { const p = project(coordinate); return new THREE.Vector3(p.x, boundary + 0.11, p.y); });
          const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: tint, transparent: true, opacity: 0.94 }));
          line.renderOrder = 4; extentGroup.add(line);
        }
      }
    }
  }
  function updateRain() {
    const limit = effectiveQuality === 'low' ? 1200 : 6000;
    const isVisible = (operatorView || snapshot.dataMode !== 'live') && weather > 0;
    atmosphere?.setRain(isVisible ? weather : 0, frameSource !== null && scenarioSky);
    rain.visible = isVisible;
    const intensity = Math.min(weather / (operatorView ? 300 : 200), 1);
    rainGeometry.instanceCount = isVisible ? Math.max(40, Math.floor(limit * Math.pow(intensity, 0.65))) : 0;
    rainMaterial.uniforms.uOpacity.value = 0.17 + intensity * 0.20;
  }
  function applyQuality() {
    const requested = preference === 'auto' ? (container.clientWidth < 760 || slowWindows >= 2 ? 'low' : 'high') : preference;
    effectiveQuality = requested;
    streetFurniture?.setQuality(requested);
    atmosphere?.setQuality(requested);
    scene.fog.near = surface ? 950 : requested === 'low' ? 390 : 500;
    scene.fog.far = surface ? 3000 : requested === 'low' ? 850 : 1100;
    lastSize = '';
    updateRain();
  }
  function setFrame(input) {
    if (disposed) return;
    const frame = input?.frame;
    const point = input?.point;
    if (!frame || !point || !finite(point.lat) || !finite(point.lon) || Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180) {
      clear(); throw new TypeError('Frame and a valid WGS84 point are required.');
    }
    const mode = input.dataMode;
    if (mode !== 'fixture' && mode !== 'live') { clear(); throw new TypeError('dataMode must be fixture or live.'); }
    const quality = frame.quality;
    const d = frame.depth_m;
    const range = frame.depth_range_m;
    const validEstimated = quality === 'estimated' && finite(d) && d >= 0 && range == null;
    const validRange = quality === 'range_only' && d == null && Array.isArray(range) && range.length === 2 && finite(range[0]) && finite(range[1]) && range[0] >= 0 && range[1] >= range[0];
    const validUnavailable = quality === 'unavailable' && d == null && range == null;
    if (!validEstimated && !validRange && !validUnavailable) { clear(); throw new TypeError('Invalid depth quality/value combination.'); }
    if (!origin) origin = clonePoint(point);
    const distanceFromOrigin = project([point.lon, point.lat]).length();
    const frameDistanceLimit = finite(options.maxFrameDistanceM) && options.maxFrameDistanceM > 0 ? options.maxFrameDistanceM : 1000;
    if (distanceFromOrigin > frameDistanceLimit) {
      if (options.origin || options.buildings?.features?.length || options.roads?.features?.length || options.satelliteUrl) {
        clear();
        throw new RangeError('Frame point lies outside the supplied local world. Supply matching point and spatial data.');
      }
      // A stand-alone person view can follow a new selected place without reusing unrelated world data.
      origin = clonePoint(point);
    }
    buildCity();
    if(!operatorView && mode!=='fixture')setPointPicking(false);
    if((!operatorView && mode!=='fixture') || (frameSource && (frameSource.point.lat!==point.lat || frameSource.point.lon!==point.lon))) inspected=null;
    frameSource = { runId: input.runId ?? null, point: clonePoint(point), validAt: frame.valid_at ?? null,
      dataMode: mode, depthState: quality, depthM: validEstimated ? d : null,
      depthRangeM: validRange ? [...range] : null, reason: frame.reason || null,
      extentFeatureCount: frame.extent?.features?.length || 0,
      extentState: frame.extent == null ? 'unavailable' : frame.extent.features?.length ? 'available' : 'empty' };
    if (operatorView) {
      operatorFrame = { location: { point: frameSource.point }, quality, mode, environmentMode:input.environmentMode,
        depthCm: validEstimated ? depthCentimetres(d) : null, rangeCm: validRange ? range.map(depthCentimetres) : null,
        reason: frameSource.reason, extent: frame.extent };
      districtField = mode === 'fixture' && validEstimated ? input.districtField ?? null : null;
      districtLayer.update(districtField, surface);
    }
    const roadStep=mode==='fixture' && input.roadStep && input.roadStep.validAt===frame.valid_at && input.roadStep.runId===input.runId ? input.roadStep : null;
    frameSource.roadSeries=!!roadStep;
    frameSource.scenarioId=roadStep?.scenarioId || null;
    showExtent(frame.extent,frameSource,roadStep);
    updateInspection();
    setSceneTime(frame.valid_at);

    if (!operatorView && mode === 'live') { weather = 0; inundation.setRain(0); }
    updateRain();
  }
  function updateInspection() {
    if(!frameSource)return;
    if (operatorView) {
      const point = inspected || frameSource.point;
      const ground = surface?.describePoint(point.lon,point.lat) ?? {kind:'unknown',groundY:null,markerY:null,elevationM:null};
      operatorReading = readOperatorPoint(operatorFrame,point,ground,districtField);
      const reading = operatorReading;
      snapshot = { ...frameSource, point:{...point}, depthState:reading.quality,
        depthM:reading.depthCm===null ? null : reading.depthCm/100,
        depthRangeM:reading.rangeCm?.map(n=>n/100) ?? null, reason:reading.reason,
        pointInfo:{...ground, atSource:reading.atRegistered,
          source:reading.atRegistered?'frame-point':reading.rangeCm?'area-range':reading.source} };
    } else {
      snapshot=inspectFramePoint(frameSource,inspected,surface,project,inundation.currentField());
    }
    const site=snapshot.pointInfo, p=project([snapshot.point.lon,snapshot.point.lat]);
    marker.visible=site.markerY!==null || !surface;
    marker.position.set(p.x,site.markerY ?? 0,p.y);
    const pin=frameSource.roadSeries ? pinSizes.road : operatorView && !site.atSource ? pinSizes.inspection : pinSizes.city;
    halo.scale.setScalar(pin.ring);
    markerStem.scale.y=pin.stem/markerStem.geometry.getAttribute('position').getY(1);
    beacon.position.y=pin.stem; beacon.scale.setScalar(pin.beacon);
    if (pinLabel) {
      pinLabel.position.y=pin.label;
      const text=(snapshot.dataMode==='fixture'?'시연 · ':'')+(site.atSource?'기준 지점':'선택 지점')+' · '+pointDepthLabel(snapshot)+(snapshot.depthState==='unavailable'?'':' m');
      if(text!==labelKey){
        labelKey=text;const pos=pinLabel.position.clone();
        disposeTree(pinLabel);marker.remove(pinLabel);
        pinLabel=textSprite(text,'#ffe898',444,64,true);pinLabel.position.copy(pos);
        pinLabel.material.sizeAttenuation=false;pinLabel.center.set(.5,0);pinLabel.material.depthTest=false;pinLabel.renderOrder=52;marker.add(pinLabel);
      }
    }
    if (!operatorView) { response.setFrame(snapshot); showDepth(); }
  }
  function setInspectionPoint(point) {
    if (disposed) return false;
    if (!frameSource) return !point;
    if(point && (!surface || (!operatorView && frameSource.dataMode!=='fixture') ||
      !finite(point.lon) || !finite(point.lat) || Math.abs(point.lon)>180 || Math.abs(point.lat)>90 ||
      (!operatorView && surface.describePoint(point.lon,point.lat).kind==='outside')))return false;
    inspected=point ? clonePoint(point) : null;updateInspection();return true;
  }
  function setPointPicking(enabled) {
    picking=!!enabled && !!surface && !!frameSource && (operatorView || frameSource.dataMode==='fixture');
    controls.enabled=!picking;renderer.domElement.style.cursor=picking?'crosshair':'';
    return picking;
  }
  function clear() {
    if (disposed) return;
    frameSource=null;operatorFrame=null;operatorReading=null;inspected=null;setPointPicking(false);portraitTop=2;portraitFitKey='';
    snapshot = { ...snapshot, runId: null, point: null, pointInfo:null, roadSeries:false, scenarioId:null, validAt: null, dataMode: null, depthState: 'unavailable', depthM: null, depthRangeM: null, reason: null, extentFeatureCount: 0, extentState: 'unavailable' };
    emptyGroup(portraitWater); emptyGroup(pointWater); emptyGroup(extentGroup);
    bands?.reset();
    districtField=null; districtLayer?.clear();
    marker.visible = false;
    response.clear(); inundation.clear(); atmosphere?.resetTime();
    if (!operatorView) showDepth();
    weather = 0; scenarioSky = true; inundation.setRain(0); updateRain();
  }
  function setWeather(mm, { scenarioSky: showScenarioSky = true } = {}) {
    if (!finite(mm) || mm < 0 || (!operatorView && mm > 200)) throw new RangeError(operatorView ? 'Rain must be nonnegative.' : 'Rain must be 0–200 mm per 60 minutes.');
    scenarioSky = showScenarioSky;
    weather = !operatorView && snapshot.dataMode === 'live' ? 0 : mm; inundation.setRain(weather); updateRain();
  }
  function setBackground(mode) {
    if (mode !== 'map' && mode !== 'satellite') throw new RangeError('Unknown background.');
    background = mode;
    if (satellite) satellite.visible = satelliteReady && mode === 'satellite';
    ground.visible = !surface && !satellite?.visible;
    applyTerrainBackground();
    if (roadsMaterial) roadsMaterial.opacity = mode === 'satellite' ? 0.40 : 0.96;
    for (const material of streetOverlayMaterials) material.opacity = material.userData.mapOpacity * (mode === 'satellite' ? 0.32 : 1);
    grid.visible = !surface && mode !== 'satellite';
  }
  function setQuality(value) {
    if (!['auto', 'low', 'high'].includes(value)) throw new RangeError('Unknown quality.');
    preference = value; slowWindows = 0; applyQuality();
  }
  function resetCamera({point, zoom} = {}) {
    if (point && (!finite(point.lon) || !finite(point.lat) || Math.abs(point.lon)>180 || Math.abs(point.lat)>90)) {
      throw new RangeError('Camera focus must be a valid WGS84 point.');
    }
    if (!point) return navigation.reset(zoom);
    const ground=project([point.lon,point.lat]);
    const shift=new THREE.Vector3(ground.x,surface?.describePoint(point.lon,point.lat).markerY ?? 0,ground.y);
    navigation.reset(zoom, shift);
  }
  function setViewpoint(eye,aim) {
    if (![eye,aim].every(v=>Array.isArray(v) && v.length===3 && v.every(Number.isFinite)))return false;
    const from=new THREE.Vector3(...eye),to=new THREE.Vector3(...aim);
    if(from.distanceTo(to)<1)return false;
    navigation.lookFrom(from,to);return true;
  }
  function focusStreet() {
    if (!snapshot.point) return false;
    const pin=project([snapshot.point.lon,snapshot.point.lat]);
    let best=null, distance=160;
    for (const feature of options.roads?.features || []) {
      const g=feature.geometry, lines=g?.type==='LineString'?[g.coordinates]:g?.type==='MultiLineString'?g.coordinates:[];
      for(const line of lines) for(let i=1;i<line.length;i++) {
        const a=project(line[i-1]), b=project(line[i]), vector=b.clone().sub(a), length=vector.length();
        if(length<12) continue;
        vector.divideScalar(length);
        const along=THREE.MathUtils.clamp(pin.clone().sub(a).dot(vector),0,length);
        const near=a.clone().addScaledVector(vector,along), dist=pin.distanceTo(near);
        if(dist>=distance || gradeAt(near.x,near.y)===null) continue;
        const direction=along>=length-along ? -1 : 1;
        const eye=near.clone().addScaledVector(vector,direction*Math.min(23,Math.max(along,length-along)*.88));
        const aim=near.clone().lerp(pin,.52).addScaledVector(vector,-direction*7);
        const ey=gradeAt(eye.x,eye.y), ay=gradeAt(aim.x,aim.y);
        if(ey===null || ay===null) continue;
        best=[new THREE.Vector3(eye.x,ey+4.9,eye.y),new THREE.Vector3(aim.x,ay+1,aim.y)];
        distance=dist;
      }
    }
    if(best) navigation.lookFrom(...best);
    return !!best;
  }
  function getSnapshot() {
    const pinNdc=marker.visible ? marker.position.clone().project(camera) : null;
    return { ...snapshot, point: snapshot.point ? { ...snapshot.point } : null,
      depthRangeM: snapshot.depthRangeM ? [...snapshot.depthRangeM] : null,
      weatherMm: weather, background, quality: effectiveQuality, qualityPreference: preference,
      cityAppearance: stats.cityAppearance ? {...stats.cityAppearance,windowPatternNames:[...stats.cityAppearance.windowPatternNames],
        finishCounts:{...stats.cityAppearance.finishCounts},frontageRoof:stats.cityAppearance.frontageRoof && {...stats.cityAppearance.frontageRoof},
        nightMix:atmosphere?.nightMix.value??0} : null,
      origin: origin ? { ...origin } : null, groundReference: 'selected-point-relative-metres',
      referencePoint:frameSource ? {...frameSource.point} : null, fieldRevision,
      pointInfo:snapshot.pointInfo ? {...snapshot.pointInfo} : null, picking,
      markerWorld:marker.visible ? marker.position.toArray() : null,
      markerViewport:pinNdc ? {x:(1+pinNdc.x)/2,y:(1-pinNdc.y)/2} : null, portraitTopM:portraitTop,
      display:bufferInfo ? {...bufferInfo,scissor:bufferInfo.scissor ? {...bufferInfo.scissor}:null} : null,
      navigation: navigation.read(), personResponse: response.read(), inundation: inundation.read(),
      terrain: surface ? { referenceM:surface.referenceElevationM, seaY:surface.seaY, layers:surface.group.children.map(m=>m.name), satelliteDraped:satelliteReady && surface.landMaterial.map===satelliteTexture } : null,
      lighting: atmosphere ? {nightMix:atmosphere.nightMix.value, lamps:atmosphere.lamps.children[0]?.count || 0,
        sky:atmosphere.skyColor.getHexString(), scenarioSky:atmosphere.scenarioSky.value} : null,
      personHeightM: 1.7, personModel: { kind: personModelKind, status: personModelStatus,
        heightM: personModelBounds?.size[1] ?? 1.7, sourceHeight: personSourceHeightM,
        bounds: personModelBounds ? JSON.parse(JSON.stringify(personModelBounds)) : null,
        uniformScale: true, animated: response.read().morphMeshes > 0, error: personModelError }, camera: { position: camera.position.toArray(), target: controls.target.toArray() },
      portraitCamera: { position: humanCamera.position.toArray(), target: [-0.10, 0.96, 0] },
      buildingCount: stats.buildingCount, detailedBuildingCount: stats.detailedBuildingCount || 0, detailBatchCount: stats.detailBatchCount || 0, facadeTypeCounts: { ...(stats.facadeTypeCounts || {}) }, facadeMethod: stats.facadeMethod || null, streetDetailAssumption: stats.streetDetailAssumption || false, heightKnownCount: stats.heightKnownCount,
      estimatedHeightCount: stats.estimatedHeightCount, unknownHeightCount: stats.unknownHeightCount };
  }
  function fitPortrait(aspect) {
    if (portraitFitKey === aspect) return;
    portraitFitKey = aspect;
    // A level, orthographic view keeps the ruler and waterline aligned at every width.
    const modelWidth = personModelBounds?.size[0] ?? 0;
    const halfWidth = Math.max(.82, modelWidth/2 + .16);
    const halfHeight = Math.max(halfWidth / aspect, (portraitTop+.3)/2);
    humanCamera.left = -halfHeight * aspect;
    humanCamera.right = halfHeight * aspect;
    const offset=Math.max(0,(portraitTop-2)/2);
    humanCamera.top = halfHeight+offset;
    humanCamera.bottom = -halfHeight+offset;
    humanCamera.updateProjectionMatrix();
  }
  function resize() {
    const outer=renderer.domElement.getBoundingClientRect();
    const cssWidth=Math.max(1,outer.width),cssHeight=Math.max(1,outer.height);
    const deviceDpr=window.devicePixelRatio || 1;
    const size=renderSize(cssWidth,cssHeight,deviceDpr,effectiveQuality,
      preference==='auto' && slowWindows<2,pixelLimit);
    const key=[cssWidth,cssHeight,size.width,size.height].join('/');
    if(key!==lastSize) {
      // All GL viewport/scissor coordinates below are physical pixels. DOM sizing stays in CSS.
      renderer.setDrawingBufferSize(size.width,size.height,1);
      camera.aspect=cssWidth/cssHeight;
      // Off-axis framing leaves room for the portrait without moving the GPS orbit pivot.
      if (viewCenterX!==.5) camera.setViewOffset(cssWidth,cssHeight,(.5-viewCenterX)*cssWidth,0,cssWidth,cssHeight);
      else camera.updateProjectionMatrix();
      lastSize=key;
    }
    const width=gl.drawingBufferWidth,height=gl.drawingBufferHeight;
    const unit=2*Math.tan(THREE.MathUtils.degToRad(camera.fov)/2)/cssHeight;
    pinLabel?.scale.set(145*unit,21*unit,1);
    lastInset=!operatorView && insetElement ? portraitPixels(outer,insetElement.getBoundingClientRect(),width,height) : null;
    if(lastInset)fitPortrait(lastInset.width/lastInset.height);
    bufferInfo={cssWidth,cssHeight,width,height,deviceDpr,pixelRatio:size.ratio,scissor:lastInset};
  }
  const observer = new ResizeObserver(() => {
    lastSize = '';
    if (preference === 'auto') applyQuality();
  });
  observer.observe(container);
  if (insetElement && insetElement !== ownInset) observer.observe(insetElement);
  const raycaster = new THREE.Raycaster();
  const anchorPlane=new THREE.Plane(new THREE.Vector3(0,1,0),0);
  const removeTap=onPointTap(renderer.domElement,event=>{
    if (operatorView && !picking && !options.onAreaPick) return;
    if(!bands && !picking && (!options.onPick || !buildingMesh))return;
    const bounds=renderer.domElement.getBoundingClientRect();
    const ignore=(options.pickExclusionElement || ownInset || insetElement)?.getBoundingClientRect();
    const x=event.clientX,y=event.clientY;
    if(x<bounds.left || x>bounds.right || y<bounds.top || y>bounds.bottom ||
      (ignore && x>=ignore.left && x<=ignore.right && y>=ignore.top && y<=ignore.bottom))return;
    raycaster.setFromCamera(new THREE.Vector2((x-bounds.left)/bounds.width*2-1,1-(y-bounds.top)/bounds.height*2),camera);
    const bandHit=bands?.hit(raycaster);
    if (bands && !picking) {
      options.onAreaPick?.(bands.select(bandHit?.object.userData.areaId));
      return;
    }
    if(picking) {
      // For a roof or facade use its visible XZ and sample straight down. Continuing
      // the oblique camera ray behind that building would select a different parcel.
      const objects=[...surface.group.children];
      if (buildingMesh) objects.push(buildingMesh);
      if (districtLayer?.pickMesh) objects.push(districtLayer.pickMesh);
      // The operator's red bands draw through roofs. A tap on a visible band
      // therefore takes its geographic position before checking visible facades.
      const hit=bandHit ?? raycaster.intersectObjects(objects,false)[0];
      const world=hit?.point || raycaster.ray.intersectPlane(anchorPlane,new THREE.Vector3());
      const point=world ? geographic(world.x,world.z) : null;
      const site=point && surface.describePoint(point.lon,point.lat);
      if(!point || (!operatorView && site.kind==='outside') || (!hit && site.kind!=='unknown' && site.kind!=='outside')) {
        options.onPointPick?.({outcome:'outside'});return;
      }
      if(setInspectionPoint(point)) options.onPointPick?.({outcome:'selected',point,kind:site.kind,
        hit:bandHit?'depth-area':hit?.object===buildingMesh?'building':hit?.object.name || 'missing-ground'});
      return;
    }
    const hit=raycaster.intersectObject(buildingMesh,false)[0];
    if(hit) {
      const range=heightPickRanges.find(item=>hit.faceIndex>=item.from && hit.faceIndex<item.to);
      options.onPick({type:'building',properties:range?.properties || {},point:geographic(hit.point.x,hit.point.z)});
    }
  });
  const contextLost = event => { event.preventDefault(); options.onError?.({ type: 'webgl', message: '3D 그래픽 연결이 끊어졌습니다. 페이지를 다시 열어 주세요.' }); };
  renderer.domElement.addEventListener('webglcontextlost', contextLost);
  try {
    const gl = renderer.getContext(), extension = gl.getExtension('WEBGL_debug_renderer_info');
    stats.gpu = extension ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  } catch { stats.gpu = 'WebGL renderer'; }
  buildCity();
  if (!operatorView) loadPersonModel();
  applyQuality();
  function animate(now) {
    if (disposed) return;
    animationId = requestAnimationFrame(animate);
    options.onRenderTick?.(now);
    const delta = now - lastTick;
    lastTick = now;
    if (document.hidden || delta > 1000) return;
    if (now - startedAt < 1500) frames.length = 0;
    frames.push(delta); if (frames.length > 240) frames.shift();
    if(!picking){navigation.advance(delta / 1000);controls.update();}
    if (!operatorView) response.tick(now, delta / 1000);
    rainMaterial.uniforms.uTime.value = now / 1000;
    if (!response.reduced()) oceanTime.value=now/1000;
    if (!operatorView) inundation.setAppearance(oceanTime.value, atmosphere?.skyColor);
    halo.visible = markerStem.visible = !!inspected || navigation.read().zoom < 5;
    resize();
    const renderStart = performance.now();
    renderer.info.reset();
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, bufferInfo.width, bufferInfo.height);
    renderer.setClearColor(atmosphere?.skyColor || 0x172930, 1); renderer.clear(true, true, true);
    renderer.render(scene, camera);
    if (lastInset) {
      const area = lastInset;
      renderer.setScissorTest(true);
      renderer.setScissor(area.x, area.y, area.width, area.height);
      renderer.setViewport(area.x, area.y, area.width, area.height);
      renderer.setClearColor(0x12262e, 1); renderer.clear(true, true, true);
      renderer.render(portrait, humanCamera);
      renderer.setScissorTest(false);
    }
    renderTimes.push(performance.now() - renderStart);
    if (renderTimes.length > 240) renderTimes.shift();
    if (now - lastStats >= 1000) {
      const sorted = [...frames].sort((a, b) => a - b);
      const mean = frames.reduce((sum, value) => sum + value, 0) / Math.max(1, frames.length);
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
      stats = { ...stats, fps: Number((1000 / Math.max(1, mean)).toFixed(1)), p95FrameMs: Number(p95.toFixed(2)),
        cpuRenderMs: Number((renderTimes.reduce((sum, value) => sum + value, 0) / Math.max(1, renderTimes.length)).toFixed(2)),
        calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, lines: renderer.info.render.lines,
        quality: effectiveQuality, insetRendered: !!lastInset };
      if (preference === 'auto' && slowWindows<2 && now - startedAt > 3500 && frames.length >= 20) {
        slowWindows = p95 > 45 ? slowWindows + 1 : 0;
        if (slowWindows >= 2) applyQuality();
      }
      options.onStats?.({ ...stats });
      lastStats = now;
    }
  }
  animationId = requestAnimationFrame(animate);
  return {
    setFrame, clear, setWeather, setBackground, setQuality, setSceneTime, focusStreet, resetCamera, setViewpoint, setRoadHighlight:inundation.setHighlight, getSnapshot, setPointPicking, setInspectionPoint,
    setCameraGesture: navigation.setGesture, setZoom: navigation.setZoom, setReducedMotion: response.setReduced,
    selectArea: id => bands?.select(id) ?? null,
    getAreas: () => bands?.read() ?? null,
    getInspection: () => operatorReading && ({...operatorReading, point:{...operatorReading.point},
      rangeCm:operatorReading.rangeCm ? [...operatorReading.rangeCm] : null}),
    redraw: () => { if (!disposed) resize(); },
    getStats: () => ({ ...stats }),
    dispose() {
      if (disposed) return;
      disposed = true;
      personModelStatus = 'disposed';
      cancelAnimationFrame(animationId);
      observer.disconnect();
      navigation.dispose();
      controls.dispose();
      removeTap();
      renderer.domElement.removeEventListener('webglcontextlost', contextLost);
      districtLayer?.dispose(); atmosphere?.dispose(); surface?.dispose(); inundation.dispose();
      satelliteTexture?.dispose(); parkMap?.dispose();
      disposeTree(scene); disposeTree([portrait, ...(personAssetRoots || [])]);
      renderer.dispose();
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
      renderer.domElement.remove();
      releaseLayout?.();
      ownInset?.remove();
      statusLabel?.remove();
    }
  };
}
