import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const paint = {
  skin: '#edc1a1', blush: '#da9385', nose: '#e5ad92', lips: '#925d60', eyes: '#293338',
  hair: '#9d9fab', silver: '#bdbec6', strand: '#868795', glasses: '#72534c',
  cardigan: '#d68067', cuffs: '#ac6053', edging: '#eba68a', shirt: '#f4dfbd', button: '#ebcbaa',
  trousers: '#5a6980', welt: '#414e61', shoe: '#454550', sole: '#353845', wood: '#986644'
};

export function joint(parent, name, x, y, z) {
  const bone = new THREE.Group();
  bone.name = name;
  bone.position.set(x, y, z);
  parent.add(bone);
  return bone;
}

function surface(points, indices) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// A horizontal section is [height, half width, front-to-back radius, centre Z].
function shell(rows, segments) {
  const points = [], indices = [];
  rows.forEach(([y, xRadius, zRadius, z = 0], row) => {
    for (let i = 0; i < segments; i++) {
      const angle = 2 * Math.PI * i / segments;
      points.push(xRadius * Math.sin(angle), y, z + zRadius * Math.cos(angle));
      if (!row) continue;
      const a = (row - 1) * segments + i, b = (row - 1) * segments + (i + 1) % segments;
      indices.push(a, b, a + segments, b, b + segments, a + segments);
    }
  });
  for (let i = 1; i < segments - 1; i++) {
    const top = (rows.length - 1) * segments;
    indices.push(0, i + 1, i, top, top + i, top + i + 1);
  }
  return surface(points, indices);
}

function hairCap(segments) {
  const points = [], indices = [];
  for (let row = 0; row <= 8; row++) {
    for (let i = 0; i < segments; i++) {
      const a = 2 * Math.PI * i / segments;
      // The parted fringe sits above the brows, curving down behind each ear to the nape.
      const hem = 1.94 - 0.87 * Math.cos(a) + 0.17 * Math.sin(2 * a - 0.5);
      const t = Math.max(0.006, row / 8) * hem;
      points.push(14.6 * Math.sin(t) * Math.sin(a), 16 + 15.5 * Math.cos(t),
        -0.3 + 12.8 * Math.sin(t) * Math.cos(a));
      if (!row) continue;
      const a0 = (row - 1) * segments + i, a1 = (row - 1) * segments + (i + 1) % segments;
      indices.push(a0, a0 + segments, a1, a1, a0 + segments, a1 + segments);
    }
  }
  return surface(points, indices);
}

export function frontDepth(rows, x, y) {
  const i = rows.findIndex(row => row[0] >= y);
  const upper = i < 0 ? rows.at(-1) : rows[i];
  const lower = i > 0 ? rows[i - 1] : upper;
  const t = upper === lower ? 0 : (y - lower[0]) / (upper[0] - lower[0]);
  const rx = THREE.MathUtils.lerp(lower[1], upper[1], t);
  const rz = THREE.MathUtils.lerp(lower[2], upper[2], t);
  const z = THREE.MathUtils.lerp(lower[3] ?? 0, upper[3] ?? 0, t);
  return z + rz * Math.sqrt(Math.max(0, 1 - (x / rx) ** 2));
}

// The torso, head and each rigid limb get one draw call, including their seams and colour panels.
export function figureParts(low) {
  const segments = low ? 12 : 24;
  const unit = new THREE.SphereGeometry(1, segments, low ? 8 : 14);
  const batches = new Map();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.87 });
  const meshes = [];
  function add(parent, color, geometry) {
    geometry.deleteAttribute('uv');
    const count = geometry.getAttribute('position').count, rgb = new THREE.Color(color);
    const tint = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) rgb.toArray(tint, 3 * i);
    geometry.setAttribute('color', new THREE.BufferAttribute(tint, 3));
    if (!batches.has(parent)) batches.set(parent, []);
    batches.get(parent).push(geometry);
  }
  function oval(parent, color, x, y, z, rx, ry, rz, tilt = 0) {
    const geometry = unit.clone().scale(rx, ry, rz).rotateZ(tilt).translate(x, y, z);
    add(parent, color, geometry);
  }
  function path(parent, color, coords, radius) {
    const curve = new THREE.CatmullRomCurve3(coords.map(p => new THREE.Vector3(...p)));
    add(parent, color, new THREE.TubeGeometry(curve, (coords.length - 1) * (low ? 2 : 4), radius, low ? 5 : 8));
  }
  function loft(parent, color, rows) { add(parent, color, shell(rows, segments)); }
  function panel(parent, color, profile, rows, lift = 0.28) {
    const points = [], indices = [], cuts = [rows[0]];
    // Follow every change in the jacket's cross-section so the cloth never cuts through the chest.
    for (let i = 1; i < rows.length; i++) {
      const [prevY, prevL, prevR] = rows[i - 1], [y, left, right] = rows[i];
      for (const [height] of profile) {
        if (height <= prevY || height >= y) continue;
        const t = (height - prevY) / (y - prevY);
        cuts.push([height, THREE.MathUtils.lerp(prevL, left, t), THREE.MathUtils.lerp(prevR, right, t)]);
      }
      cuts.push(rows[i]);
    }
    cuts.forEach(([y, left, right], row) => {
      for (let j = 0; j <= 4; j++) {
        const x = THREE.MathUtils.lerp(left, right, j / 4);
        points.push(x, y, frontDepth(profile, x, y) + lift);
        if (!row || !j) continue;
        const n = (row - 1) * 5 + j - 1;
        indices.push(n, n + 1, n + 5, n + 1, n + 6, n + 5);
      }
    });
    add(parent, color, surface(points, indices));
  }
  function finish() {
    for (const [bone, geometries] of batches) {
      const mesh = new THREE.Mesh(mergeGeometries(geometries), material);
      bone.add(mesh); meshes.push(mesh);
      for (const geometry of geometries) geometry.dispose();
    }
    batches.clear();
    unit.dispose();
  }
  return { add, oval, path, loft, panel, finish, segments,
    dispose() { for (const mesh of meshes) mesh.geometry.dispose(); material.dispose(); } };
}

// Solve a two-link joint with a planted end, in the model's local centimetres.
export function createHinge() {
  const axis = new THREE.Vector3(), bend = new THREE.Vector3();
  return (start, finish, first, second, outward) => {
    axis.subVectors(finish, start);
    const distance = axis.length();
    axis.multiplyScalar(1 / distance);
    const along = THREE.MathUtils.clamp((distance * distance + first * first - second * second) / (2 * distance), 0, first);
    outward.addScaledVector(axis, -axis.dot(outward)).normalize();
    return bend.copy(start).addScaledVector(axis, along)
      .addScaledVector(outward, Math.sqrt(Math.max(0, first * first - along * along)));
  };
}

export function createGuardianModel(low = false) {
  const root = new THREE.Group();
  root.name = 'Elder';
  root.rotation.y = -0.12;
  const parts = figureParts(low);
  const { oval, path, loft, panel } = parts;
  const torso = joint(root, 'Torso', 0, 82, 0);
  const coat = [[-6,17.5,11.3],[-4,20.2,12.9],[3,20.8,13.4],[14,19.5,13.1,0.7],
    [26,20.1,14,0.9],[35,21,12.7,0.5],[40,20,10.8],[44,14.7,8.5],[46,8.5,7.5]];
  loft(torso, paint.cardigan, coat);
  panel(torso, paint.shirt, coat, [[22,-1.3,1.2],[31,-5,5],[40,-8,8],[45,-7.8,7.8]]);
  panel(torso, paint.edging, coat, [[-5,-1.75,0.7],[8,-1.6,0.7],[18,-1.4,0.9],[23,-1.2,1]]);
  for (const side of [-1, 1]) {
    const lapel = [[22,0.5,1.35],[33,3.2,8.2],[40,5.8,11.4],[45,7.1,8.25]];
    panel(torso, paint.edging, coat, lapel.map(([y,a,b]) => [y, side < 0 ? -b : a, side < 0 ? -a : b]), 0.55);
    const pocket = [[-0.4,8.2,13.4],[1.7,6.6,15.7],[9,6.5,15.6],[10.4,7.1,15.1]];
    panel(torso, paint.cuffs, coat, pocket.map(([y,a,b]) => [y, side < 0 ? -b : a, side < 0 ? -a : b]));
  }
  for (const y of [0, 8.5, 17]) oval(torso, paint.button, -0.45, y, frontDepth(coat, 0, y) + 0.65, 1.15, 1.18, 0.55);
  loft(torso, paint.skin, [[43,4.9,4.6],[47,5.1,4.8,0.8],[50.5,5.2,5.1,1.1]]);
  const head = joint(torso, 'Head', 0, 47, 1);
  const face = [[0.2,3.7,3.8,1.3],[2.4,8,7.2,1.25],[7.4,11.9,9.9,1.0],
    [13.6,13.7,11.2,0.5],[20.7,13.1,10.8],[25.6,11,9],[29.2,6.8,5.5]];
  loft(head, paint.skin, face);
  parts.add(head, paint.hair, hairCap(parts.segments));
  const bun = joint(head, 'SilverBun', -1.5, 34.25, -4.2);
  oval(bun, paint.silver, 0, 0, 0, 8.2, 6.75, 7.4);
  path(bun, paint.hair, [[-6.7,1.4,3],[-1.7,3.1,5.8],[3.2,2.3,5.7],[6.8,-0.4,3.6]], 0.5);
  // Swept silver locks give the fringe a readable silhouette even in the compact inset.
  oval(head, paint.silver, -5, 25.5, 8, 7.4, 2.25, 3.4, 0.3);
  oval(head, paint.hair, 7.2, 24.8, 7.2, 6.2, 2.4, 3.8, -0.44);
  oval(head, paint.nose, 0, 12.8, 11.5, 2.45, 2.8, 2.8);
  const mouth = joint(head, 'Mouth', 0, 7.35, 11);
  path(mouth, paint.lips, [[-3.4,0.55,-0.65],[0,-0.75,0.05],[3.4,0.55,-0.65]], 0.62);
  path(head, paint.glasses, [[-1.9,17.1,12],[0,17.65,12.5],[1.9,17.1,12]], 0.47);
  const sides = [-1, 1].map(side => {
    const prefix = side < 0 ? 'Left' : 'Right';
    oval(head, paint.skin, side * 12.9, 13.1, -0.2, 2.3, 3.55, 2.6);
    oval(head, paint.blush, side * 8.1, 10.6, 9.3, 2.7, 1.25, 0.72, -side * 0.16);
    const eye = joint(head, prefix + 'Eye', side * 5, 16, 10.8);
    oval(eye, paint.eyes, 0, 0, 0.45, 1.35, 1.45, 0.75);
    const rim = new THREE.TorusGeometry(1, 0.103, low ? 5 : 8, low ? 16 : 28);
    parts.add(head, paint.glasses, rim.scale(4.32, 3.49, 4.2).rotateY(side * 0.2).translate(side * 5.8, 16, 11.5));
    path(head, paint.glasses, [[side * 9.7,16.7,10.6],[side * 11.9,17,7],[side * 13.2,16.3,0.6]], 0.48);
    const brow = joint(head, prefix + 'Brow', side * 5.4, 20, 10.5);
    oval(brow, paint.strand, 0, 0, 0.35, 3.0, 0.78, 0.78, -side * 0.065);
    const upper = joint(torso, prefix + 'Shoulder', side * 17.2, 39.1, 0);
    loft(upper, paint.cardigan, [[-23,4.9,5.3],[-18,5.65,5.8],[-7,7.25,7.2],
      [-2,6.9,6.8],[3,5.2,5.2],[5,2.2,2.4]]);
    const elbow = joint(upper, prefix + 'Elbow', 0, -22, 0);
    loft(elbow, paint.cardigan, [[-20,4.75,4.9],[-16,5.05,5.1],[-6,5.45,5.65],[-1,5.55,5.65],[2,4.6,4.8]]);
    loft(elbow, paint.cuffs, [[-20.2,4.6,4.85],[-19.6,4.92,5.05],[-16.6,5.1,5.2]]);
    oval(elbow, paint.skin, 0, -23.7, 0.5, 4.1, 5.75, 3.65);
    oval(elbow, paint.nose, -side * 3.25, -23, 1.6, 1.45, 2.8, 1.8, -side * 0.18);
    const ankle = new THREE.Vector3(side * 9.2, 8.6, side * 1.35);
    const shin = joint(root, prefix + 'Ankle', ankle.x, ankle.y, ankle.z);
    loft(shin, paint.trousers, [[-0.4,5.3,5.8],[1.4,6.25,6.4],[7.5,6.4,6.5],[25,7.4,7.3],[37.5,7.2,7.35]]);
    const thigh = joint(root, prefix + 'Knee', 0, 45, 0);
    loft(thigh, paint.trousers, [[-2.1,6.75,6.9],[1.1,7.45,7.6],[17,8.5,8.6],[33,9.1,9.2],[40,9.4,9.1]]);
    const shoe = joint(root, prefix + 'Shoe', ankle.x, 0, ankle.z);
    loft(shoe, paint.sole, [[0,6.35,10.5,3.2],[1.5,6.9,11.4,3.4],[2.6,6.85,11.3,3.4]]);
    loft(shoe, paint.shoe, [[2.2,6.75,11.15,3.4],[4.7,6.65,11.1,3.5],[6.7,6.1,9.2,2.1],[9.4,5.4,5.8]]);
    path(shoe, paint.welt, [[-5.3,6.1,5.8],[0,7.5,7.1],[5.3,6.1,5.8]], 0.62);
    return { side, upper, elbow, shin, thigh, ankle, brow, eye };
  });
  const cane = joint(root, 'WalkingStick', 35, 0, 6.3);
  loft(cane, paint.wood, [[1.6,1.2,1.2],[48,1.35,1.35],[80,1.55,1.55]]);
  loft(cane, paint.sole, [[0,1.7,1.7],[1.2,1.78,1.78],[4.6,1.48,1.48]]);
  path(cane, paint.wood, [[0,78.5,0],[-0.8,81.4,0],[-3.5,82.7,0],[-8,82.1,0]], 1.9);
  parts.finish();

  const up = new THREE.Vector3(0,1,0), down = new THREE.Vector3(0,-1,0);
  const hinge = createHinge(), direction = new THREE.Vector3();
  const end = new THREE.Vector3(), inverse = new THREE.Quaternion(), rotation = new THREE.Quaternion();
  const applied = { hipX: 0, lean: 0, headPitch: 0, looking: 0, reach: 0, support: 0 };
  function pose(level, sway = 0, glance = 0) {
    const shallow = Math.min(level, 1), balance = THREE.MathUtils.clamp(level - 1, 0, 1);
    const brace = THREE.MathUtils.clamp((level - 2) / 0.68, 0, 1);
    const high = THREE.MathUtils.clamp((level - 2.68) / 0.32, 0, 1);
    const looking = glance * shallow * (1 - balance);
    const reach = balance * Math.max(0, -sway), load = balance * Math.max(0, sway);
    const bearing = brace * load;
    torso.position.set(0.7 * shallow + 1.3 * balance + 2.8 * brace - 2.9 * reach + 2.1 * load + 4.3 * bearing,
      82 - 0.6 * shallow - 1.3 * balance - 1.9 * brace - 1.3 * looking - 0.9 * load - 3.9 * bearing,
      -0.7 * balance + 0.9 * looking);
    torso.rotation.set(0.052 * balance + 0.075 * brace + 0.105 * looking, 0.06 * balance + 0.075 * reach,
      -0.022 * shallow + 0.038 * balance - 0.072 * brace + 0.062 * reach - 0.047 * load - 0.124 * bearing);
    head.rotation.set(0.235 * shallow - 0.16 * balance - 0.045 * high + 0.47 * looking + 0.08 * bearing,
      -0.12 * shallow + 0.19 * balance - 0.38 * looking + 0.16 * bearing, 0.04 * shallow - 0.05 * balance - 0.07 * reach);
    mouth.scale.y = 1 - 0.62 * shallow - 1.22 * balance - 0.52 * brace - 0.18 * bearing;
    mouth.position.y = 7.35 - 0.45 * balance - 0.17 * bearing;
    for (const { side, upper, elbow, shin, thigh, ankle, brow, eye } of sides) {
      brow.rotation.z = -side * (0.11 * shallow + 0.22 * balance + 0.1 * brace + 0.07 * looking + 0.08 * bearing);
      brow.position.y = 20 + 0.42 * balance + 0.25 * brace;
      eye.scale.y = 1 + 0.12 * balance + 0.12 * brace;
      end.set(torso.position.x + side * 8.8, torso.position.y, torso.position.z);
      const knee = hinge(ankle, end, 37, 38, direction.set(0,0,1));
      shin.quaternion.setFromUnitVectors(up, direction.subVectors(knee, ankle).normalize());
      thigh.position.copy(knee);
      thigh.quaternion.setFromUnitVectors(up, direction.subVectors(end, knee).normalize());
      if (side < 0) {
        upper.rotation.set(-0.07 - 0.12 * balance - 0.18 * looking, 0.08 * shallow,
          -0.21 - 0.22 * shallow - 0.76 * balance - 0.2 * brace - 0.19 * reach + 0.23 * load - 0.32 * bearing);
        elbow.rotation.set(-0.12 - 0.28 * shallow - 0.13 * balance - 0.48 * brace - 0.34 * high -
          0.25 * looking - 0.4 * bearing, 0, -0.07 * balance - 0.18 * reach - 0.45 * bearing);
      } else {
        end.set(-4.9,82.45,0).add(cane.position).sub(torso.position).applyQuaternion(inverse.copy(torso.quaternion).invert());
        const bend = hinge(upper.position, end, 22, 24, direction.set(0.86 + 0.3 * balance, 0.06, 0.45));
        upper.quaternion.setFromUnitVectors(down, direction.subVectors(bend, upper.position).normalize());
        rotation.setFromUnitVectors(down, direction.subVectors(end, bend).normalize());
        elbow.quaternion.copy(upper.quaternion).invert().multiply(rotation);
      }
    }
    applied.hipX = torso.position.x;
    applied.lean = THREE.MathUtils.radToDeg(torso.rotation.z);
    applied.headPitch = THREE.MathUtils.radToDeg(head.rotation.x);
    applied.looking = looking;
    applied.reach = reach;
    applied.support = bearing;
    return applied;
  }
  pose(0);
  return { root, pose, dispose: parts.dispose };
}
