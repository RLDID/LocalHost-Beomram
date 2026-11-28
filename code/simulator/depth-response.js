import * as THREE from 'three';
import { poseLevelCm } from './depth-pose.js';

const neutral = { wade: 0, brace: 0, concern: 0, label: '편안한 자세' };
const step = depthM => poseLevelCm(depthM * 100);
const poses = [neutral,
  { wade: .44, brace: 0, concern: .24, label: '발밑을 살피는 자세' },
  { wade: 1, brace: 0, concern: .64, label: '팔을 벌려 균형 잡기' },
  { wade: 0, brace: 1, concern: 1, label: '팔을 올리고 몸 지탱하기' }
];

export function createDepthResponse(fallback) {
  let target = neutral, weights = [0,0,0], meshes = [];
  let depthState = 'unavailable', reducedOverride = null, still = true;
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let lastWeights = [-1,-1,-1];
  const parts = fallback.children.map(mesh => ({ mesh, position: mesh.position.clone(), rotation: mesh.rotation.clone(), scale: mesh.scale.clone() }));
  const vertex = new THREE.Vector3(), pivot = new THREE.Vector3();
  const axisX = new THREE.Vector3(1,0,0), axisZ = new THREE.Vector3(0,0,1);
  function apply(wade, brace, concern) {
    if ([wade,brace,concern].every((x,i)=>Math.abs(x-lastWeights[i])<.00015)) return;
    lastWeights = [wade,brace,concern];
    for (const obj of meshes) {
      const ids = obj.morphTargetDictionary, values = obj.morphTargetInfluences;
      for (const [key, val] of [['Wade',wade],['Brace',brace],['Concern',concern]]) if (ids[key] !== undefined) values[ids[key]] = val;
    }
    if (!fallback.visible) return;
    for (const {mesh,position,rotation,scale} of parts) {
      const side = Math.sign(position.x);
      mesh.position.copy(position); mesh.rotation.copy(rotation);
      const bend = .45*wade + 1.15*brace;
      if (Math.abs(position.x) > .19 && position.y > .7 && position.y < 1.45) {
        const lower = position.y < 1.1;
        vertex.copy(position);
        if (lower) { pivot.set(side*.248,1.105,0); vertex.sub(pivot).applyAxisAngle(axisX,-bend*.77).add(pivot); }
        pivot.set(side*.172,1.38,0);
        vertex.sub(pivot).applyAxisAngle(axisZ,side*bend).applyAxisAngle(axisX,-bend*.45).add(pivot);
        mesh.position.copy(vertex);
        mesh.rotation.z += side*bend; mesh.rotation.x -= bend*(lower?1.22:.45);
      } else if (position.y > .07 && position.y < .88) {
        mesh.position.x += side*.017*bend; mesh.rotation.z += side*.065*bend;
      }
      if (position.y > .85) mesh.position.y -= .045*bend;
      if (mesh.name.startsWith('Brow')) { mesh.rotation.z -= side*.4*concern; mesh.position.y += .016*concern; }
      if (mesh.name === 'Mouth') mesh.scale.y = scale.y*(1+4*concern);
    }
  }
  function setFrame(frame) {
    depthState = frame?.depthState || 'unavailable';
    if (depthState === 'estimated') target = poses[step(frame.depthM)];
    else if (depthState === 'range_only') {
      const [lo,hi]=frame.depthRangeM;
      const guaranteed=poses[step(lo)];
      target={...guaranteed,label:step(lo)===step(hi)?'구간 · '+guaranteed.label:'수심 구간 · 보수적 자세'};
    } else target = {...neutral,label:'수심 미산출 · 기본 자세'};
    if (depthState === 'unavailable' || reduced()) snap();
    else still = false;
  }
  function reduced() { return reducedOverride ?? motionQuery.matches; }
  function snap() {
    weights=[target.wade,target.brace,target.concern];
    apply(...weights);still=true;
  }
  function tick(now,seconds) {
    if (reduced()) { if (!still || weights.some((v,i)=>v!==[target.wade,target.brace,target.concern][i])) snap();else apply(...weights);return; }
    const vals=[target.wade,target.brace,target.concern];
    if (!still) {
      const t=1-Math.exp(-Math.min(.1,seconds)*10);
      weights=weights.map((v,i)=>v+(vals[i]-v)*t);
      if(weights.every((v,i)=>Math.abs(v-vals[i])<.0015)){weights=vals;still=true;}
    }
    const swell=depthState==='estimated' ? 1-.035*(1+Math.sin(now*.0036)) : 1;
    apply(weights[0]*swell,weights[1]*swell,weights[2]);
  }
  return {
    setFrame,tick,reduced, setReduced(value) { reducedOverride = value === null ? null : Boolean(value); if(reduced())snap();else still=false; },
    attach(root) {
      meshes=[]; root.traverse(obj=>{if(obj.morphTargetDictionary?.Wade!==undefined && obj.morphTargetDictionary?.Brace!==undefined) meshes.push(obj);});
      lastWeights=[-1,-1,-1];apply(...weights);
    },
    read:()=>({depthState,label:target.label,reducedMotion:reduced(),morphMeshes:meshes.length,
      weights:{wade:lastWeights[0],brace:lastWeights[1],concern:lastWeights[2]}}),
    clear(){setFrame(null);snap();}
  };
}
