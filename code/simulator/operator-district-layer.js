import * as THREE from 'three';
import { depthBandShader, districtDepthBands, validWetTriangle } from './operator-district-palette.js';
import { prepareDistrictRelief } from './operator-district-relief.js';

function districtMaterial() {
  const colors = districtDepthBands.map(band => {
    const rgb = new THREE.Color(band.color);
    return new THREE.Vector4(rgb.r, rgb.g, rgb.b, band.opacity);
  });
  return new THREE.ShaderMaterial({
    uniforms: { bandColors: { value: colors } },
    vertexShader: `
      attribute float depthCm;
      varying float vDepthCm;
      void main() {
        vDepthCm = depthCm;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec4 bandColors[${colors.length}];
      varying float vDepthCm;
      void main() {
        vec4 band;
        ${depthBandShader('band','bandColors','vDepthCm')}
        gl_FragColor = band;
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
    forceSinglePass: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    toneMapped: false
  });
}

/** Attach outside the replaceable source-polygon group. All wet triangles share one draw. */
export function createDistrictLayer(group) {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), districtMaterial());
  mesh.name = 'Synthetic district inundation';
  mesh.visible = false;
  mesh.renderOrder = 4; // Above road paint; source ranges and their boundaries draw at 20–24.
  group.add(mesh);
  let field = null, terrain = null, drape = null, capacity = 0, disposed = false;

  function reserve(count, used = 0) {
    if (count <= capacity) return;
    capacity = Math.max(count, Math.ceil(capacity * 1.5));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('depthCm', new THREE.BufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage));
    if (used) for (const name of ['position','depthCm']) {
      const old = mesh.geometry.getAttribute(name);
      geometry.getAttribute(name).array.set(old.array.subarray(0,used*old.itemSize));
    }
    mesh.geometry.dispose();
    mesh.geometry = geometry;
  }
  function clear() {
    field = null;
    mesh.visible = false;
    mesh.geometry.setDrawRange(0, 0);
  }
  function update(next, surface) {
    if (disposed || (next === field && surface === terrain)) return;
    clear();
    field = next;
    if (surface !== terrain) {
      terrain = surface;
      drape = null;
      // The beach is painted above the land mesh. At an oblique angle its depth bias
      // can hide tens of centimetres of water unless the inundation uses the same bias.
      const beach=surface?.beachMaterial;
      mesh.material.polygonOffsetFactor=Math.min(-1,beach?.polygonOffsetFactor ?? -1);
      mesh.material.polygonOffsetUnits=Math.min(-1,beach?.polygonOffsetUnits ?? -1);
    }
    const input = next?.triangles;
    if (!input?.length || input.length % 12 || !surface?.project || !surface.groundYAtWorld) return;
    drape ??= prepareDistrictRelief(surface);
    reserve(input.length / 4);
    const bounds = new THREE.Box3();
    function project(i) {
      const point = surface.project(input[i],input[i+1]);
      point.cm = input[i+3];
      return point;
    }
    let count = 0;
    const world = new THREE.Vector3();
    function vertex(p, floor) {
      world.set(p.x,floor + p.cm/100,p.z);
      mesh.geometry.getAttribute('position').setXYZ(count,world.x,world.y,world.z);
      mesh.geometry.getAttribute('depthCm').setX(count++,p.cm);
      bounds.expandByPoint(world);
    }
    function add(a,ay,b,by,c,cy) {
      reserve(count+3,count);
      vertex(a,ay); vertex(b,by); vertex(c,cy);
    }
    for (let i = 0; i < input.length; i += 12) {
      if (!validWetTriangle(input, i)) continue;
      drape([project(i),project(i+4),project(i+8)],add);
    }
    if (!count) return;
    for (const attr of Object.values(mesh.geometry.attributes)) {
      attr.clearUpdateRanges(); attr.addUpdateRange(0, count * attr.itemSize); attr.needsUpdate = true;
    }
    mesh.geometry.boundingBox = bounds;
    mesh.geometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere());
    mesh.geometry.setDrawRange(0, count);
    mesh.visible = true;
  }
  return { update, clear, get pickMesh() { return mesh.visible ? mesh : null; }, dispose() {
    if (disposed) return;
    disposed = true;
    clear();
    drape = terrain = null;
    mesh.removeFromParent();
    mesh.geometry.dispose(); mesh.material.dispose();
  } };
}
