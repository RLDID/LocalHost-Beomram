import * as THREE from 'three';
import { createHinge, figureParts, frontDepth, joint } from './guardian-person-model.js';

const color = {
  skin: '#f1c9a5', nose: '#e8b592', ear: '#d99b7f', mouth: '#995d4c', eyes: '#302b2b',
  hair: '#3b2f2a', fringe: '#443730', jacket: '#2f6fd6', sleeve: '#2a63c4', trim: '#214f9a',
  stitch: '#86abe5', zipper: '#bdcde0', trousers: '#4a5568', seam: '#394559',
  shoes: '#273343', sole: '#1e2733', laces: '#8793a1'
};

function sweptHair(segments) {
  const arc = 0.75 * Math.PI;
  const cap = new THREE.SphereGeometry(1, segments, 8, 0, 2 * Math.PI, 0, arc);
  const positions = cap.getAttribute('position');
  for (let i = 0; i < positions.count; i++) {
    const azimuth = Math.atan2(positions.getX(i), positions.getZ(i));
    // Cut the fringe above the eyebrows and drop the back of the cap towards the nape.
    const edge = 1.79 - 0.69 * Math.cos(azimuth) + 0.14 * Math.sin(2 * azimuth - 0.4);
    const t = Math.acos(THREE.MathUtils.clamp(positions.getY(i), -1, 1)) / arc * edge;
    positions.setXYZ(i, 10.05 * Math.sin(t) * Math.sin(azimuth), 11.5 + 11.5 * Math.cos(t),
      0.15 + 9.8 * Math.sin(t) * Math.cos(azimuth));
  }
  cap.computeVertexNormals();
  return cap;
}

/** An authored 170 cm figure with the proportions and clothing of HeightParts' Adult. */
export function createAdultMaleModel(low = false) {
  const root = new THREE.Group();
  root.name = 'AdultMale';
  root.rotation.y = -0.11;
  const parts = figureParts(low);
  const { loft, panel, oval, path } = parts;
  const torso = joint(root, 'Torso', 0, 86, 0);
  const jacket = [[-8,17.3,12.1,1],[-6.3,18.3,12.6,0.95],[-2,18.4,12.3,0.8],[11,17.1,10.8],
    [26,18.6,11.4,0.5],[39,21,12.4,0.6],[47,21.1,11.3],[51,18.1,9.6],[55,9.7,7.1],[56,6.5,6.1]];
  loft(torso, color.jacket, jacket);
  panel(torso, color.trim, jacket, [[-7.5,-0.8,0.8],[22,-0.65,0.65],[55,-0.7,0.7]]);
  panel(torso, color.trim, jacket, [[-1,0.9,15.9],[0.2,0.9,16.1]], 0.36);
  oval(torso, color.zipper, 0, 47.4, frontDepth(jacket, 0, 47.4) + 0.7, 0.65, 1.6, 0.45, -0.18);
  loft(torso, color.trim, [[53.5,7,6.6],[54.8,7,6.4],[57.8,6.6,6.2,0.3]]);
  loft(torso, color.skin, [[55.2,4.3,4.4],[58.6,4.4,4.3],[63.8,4.7,4.7,0.6]]);
  const head = joint(torso, 'Head', 0, 61, 0.9);
  loft(head, color.skin, [[0,3.1,3.7,1],[1.6,5.4,5.4,1.05],[5.6,8.2,7.25,0.8],
    [10.2,9.05,8.1,0.35],[15.1,8.9,8.05],[18.4,7.9,7.3],[20.2,5.9,5.6]]);
  parts.add(head, color.hair, sweptHair(parts.segments));
  oval(head, color.fringe, -3.45, 18.4, 6.6, 5.2, 1.3, 2.1, 0.18);
  oval(head, color.nose, 0, 8.6, 8.3, 1.45, 1.95, 1.7);
  const mouth = joint(head, 'Mouth', 0, 4.6, 7.8);
  path(mouth, color.mouth, [[-2.65,0.38,-0.43],[0,-0.42,0.2],[2.65,0.38,-0.43]], 0.44);

  const sides = [-1, 1].map(side => {
    const prefix = side < 0 ? 'Left' : 'Right';
    oval(head, color.skin, side * 8.7, 9.1, -0.25, 1.65, 2.3, 1.45);
    oval(head, color.ear, side * 9.65, 9.1, 0.05, 0.65, 1.32, 1.1);
    const eye = joint(head, prefix + 'Eye', side * 3.5, 10.9, 7.8);
    oval(eye, color.eyes, 0, 0, 0.15, 1.03, 0.93, 0.62);
    const brow = joint(head, prefix + 'Brow', side * 3.65, 13.1, 7.55);
    oval(brow, color.hair, 0, 0, 0, 2.05, 0.52, 0.6, -side * 0.06);
    function seam(y, x) { return [side*x, y, frontDepth(jacket,x,y) + 0.44]; }
    path(torso, color.trim, [seam(7,13.9),seam(10,12.8),seam(15.7,9.7)], 0.50);
    path(torso, color.stitch, [seam(37.5,5.5),seam(39.2,12),seam(42.6,18.2)], 0.29);
    const upper = joint(torso, prefix + 'Shoulder', side * 18, 48.7, 0);
    loft(upper, color.sleeve, [[-28,4.65,5],[-20,5.45,5.8],[-9,6.55,6.55],[-2,6.9,6.8],[2.4,5.8,5.6],[4.8,2.4,2.6]]);
    const elbow = joint(upper, prefix + 'Elbow', 0, -26.9, 0);
    loft(elbow, color.sleeve, [[-22.6,3.8,4.0],[-17,4.3,4.55],[-7.8,5.0,5.3],[-1.1,5.0,5.25],[2,4.45,4.75]]);
    loft(elbow, color.trim, [[-23.1,3.75,3.95],[-22.4,4.05,4.22],[-19.5,4.12,4.3]]);
    oval(elbow, color.skin, 0, -26.4, 0.75, 3.2, 5.05, 2.55);
    oval(elbow, color.nose, -side * 2.4, -26, 1.65, 1.1, 2.65, 1.3, -side * 0.2);

    const ankle = new THREE.Vector3(side * 9.5, 7.65, side * 1.45);
    const shin = joint(root, prefix + 'Ankle', ankle.x, ankle.y, ankle.z);
    loft(shin, color.trousers, [[-0.8,4.85,5.25],[1.2,5.7,6.05],[7,5.45,5.95],[23,6.45,6.9],[39.8,6.2,6.75]]);
    const thigh = joint(root, prefix + 'Knee', 0, 46.8, 0);
    loft(thigh, color.trousers, [[-1.1,6.2,6.8],[1.6,6.55,7.0],[17,7.65,8.45],[32,7.5,7.8,-1.1],[40.6,7.0,6.5,-1.5]]);
    path(thigh, color.seam, [[side*6.24,0,0.8],[side*7.8,19,0.3],[side*8.4,35,0.2]], 0.32);
    const shoe = joint(root, prefix + 'Shoe', ankle.x, 0, ankle.z);
    loft(shoe, color.sole, [[0,5.65,10.55,3.3],[1.5,6.07,11,3.35],[2.1,6.05,10.95,3.35]]);
    loft(shoe, color.shoes, [[2,5.99,10.85,3.35],[4.4,5.78,10.3,3.35],[6.0,5.5,8.2,2.1],[8.4,4.7,5.3]]);
    path(shoe, color.laces, [[-3.8,5.7,6.6],[0,6.7,7.9],[3.8,5.7,6.6]], 0.43);
    return { side, eye, brow, upper, elbow, ankle, shin, thigh };
  });
  parts.finish();

  const hinge = createHinge();
  const direction = new THREE.Vector3(), hip = new THREE.Vector3(), up = new THREE.Vector3(0,1,0);
  const clamp = THREE.MathUtils.clamp;
  const applied = { hipX: 0, lean: 0, headPitch: 0, looking: 0, reach: 0, support: 0 };
  function pose(level, shift = 0, glance = 0) {
    const shallow = clamp(level,0,1), balance = clamp(level-1,0,1);
    const brace = clamp((level-2)/0.68,0,1), high = clamp((level-2.68)/0.32,0,1);
    const raised = clamp(level-3,0,1);
    const looking = glance * shallow * (1-balance);
    const weight = shift * balance;
    // The knees absorb the weight transfer while the ankles remain on the chart's zero.
    torso.position.set(0.55*shallow + 0.95*brace + weight*(2.4 + 3.8*brace), 86 - 0.5*shallow -
      1.4*balance - 2.85*brace - 1.7*Math.abs(weight)*brace, -0.55*brace + 0.6*looking);
    torso.rotation.set(0.045*balance + 0.055*brace + 0.08*looking, -0.03*balance + 0.055*weight,
      -0.017*shallow - 0.027*brace - weight*(0.052 + 0.095*brace));
    head.rotation.set(0.195*shallow - 0.125*balance - 0.11*high + 0.36*looking - 0.075*raised,
      -0.11*shallow + 0.17*balance - 0.24*looking + 0.085*weight, -0.035*weight);
    mouth.scale.y = 1 - 0.52*shallow - 1.13*balance - 0.52*brace;
    for (const { side,brow,eye,upper,elbow,ankle,shin,thigh } of sides) {
      brow.rotation.z = -side*(0.09*shallow + 0.15*balance + 0.1*brace + 0.09*looking);
      eye.scale.y = 1 + 0.16*balance + 0.1*brace;
      const counter = side*weight;
      const leading = side > 0 ? 1 : 0;
      upper.rotation.set(-0.06 - (0.15 + 0.18*leading)*balance - 0.26*brace - 0.35*raised - 0.09*looking,
        side*(0.09*shallow + 0.08*brace),
        side*(0.09 + 0.10*shallow + (0.44 - 0.13*leading)*balance + 0.14*brace + 0.09*high + 0.09*counter*(1+brace)));
      elbow.rotation.set(-0.14 - 0.14*shallow - 0.27*balance - 0.52*brace - 0.24*high - 0.56*raised -
        0.22*leading*balance - 0.14*counter*brace, 0, side*(0.04 - 0.16*balance - (0.10+0.58*leading)*brace));
      hip.set(torso.position.x + side*8.7,torso.position.y,torso.position.z);
      const knee = hinge(ankle,hip,39.5,39.5,direction.set(0,0,1));
      shin.quaternion.setFromUnitVectors(up,direction.subVectors(knee,ankle).normalize());
      thigh.position.copy(knee);
      thigh.quaternion.setFromUnitVectors(up,direction.subVectors(hip,knee).normalize());
    }
    applied.hipX = torso.position.x;
    applied.lean = THREE.MathUtils.radToDeg(torso.rotation.z);
    applied.headPitch = THREE.MathUtils.radToDeg(head.rotation.x);
    applied.looking = looking;
    applied.reach = Math.abs(weight);
    return applied;
  }
  pose(0);
  return { root, pose, dispose: parts.dispose };
}
