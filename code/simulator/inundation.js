import * as THREE from 'three';
import { depthBandShader, depthColorCm, districtDepthBands } from './operator-district-palette.js';

function insideRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > z) !== (b.y > z) && x < (b.x - a.x) * (z - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function containsXZ(x, z, rings) {
  return rings.length > 0 && insideRing(x, z, rings[0]) && !rings.slice(1).some(hole => insideRing(x, z, hole));
}

// Each texture cell describes the same land column for the road, wall and water shaders.
// The lower/upper surfaces are illustrative hydraulic heads relative to the selected ground.
export function rasterizeFlood(features, project, gradeAt, point, snapshot, resolution = 144) {
  const zones = [];
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const datum = gradeAt(point.x, point.y);
  if (!Number.isFinite(datum)) return null;
  for (const feature of features || []) {
    const interval = feature.properties?.depth_range_m;
    if (!Array.isArray(interval) || interval.length !== 2 || !interval.every(Number.isFinite) || interval[0] < 0 || interval[1] <= 0 || interval[1] < interval[0]) continue;
    const input = feature.geometry;
    const polygons = input?.type === 'Polygon' ? [input.coordinates] : input?.type === 'MultiPolygon' ? input.coordinates : [];
    for (const polygon of polygons) {
      const rings = polygon.map(ring => ring.map(project)).filter(ring => ring.length >= 3);
      if (!rings.length || !rings.every(ring => ring.every(v => Number.isFinite(v.x) && Number.isFinite(v.y)))) continue;
      const pins = containsXZ(point.x, point.y, rings);
      // A point may be dry even when the independent area product contains a flood zone.
      // Anchor the zone to the point only when that estimate agrees with its interval.
      const pointFits = pins && snapshot.depthState === 'estimated' && snapshot.depthM > 0 && snapshot.depthM >= interval[0] && snapshot.depthM <= interval[1];
      const rangeFits = pins && snapshot.depthState === 'range_only' && snapshot.depthRangeM?.[1] > 0 &&
        snapshot.depthRangeM[0] <= interval[1] && snapshot.depthRangeM[1] >= interval[0];
      const levels = pointFits ? [snapshot.depthM, snapshot.depthM] : rangeFits ? snapshot.depthRangeM : interval;
      if (!levels || levels[1] <= 0) continue;
      const box = new THREE.Box2().setFromPoints(rings[0]);
      minX = Math.min(minX, box.min.x); minZ = Math.min(minZ, box.min.y);
      maxX = Math.max(maxX, box.max.x); maxZ = Math.max(maxZ, box.max.y);
      zones.push({ rings, box, low: datum + levels[0], high: datum + levels[1], maxDepth: interval[1] });
    }
  }
  if (!zones.length || maxX <= minX || maxZ <= minZ) return null;
  const cell = Math.max(.45, (maxX - minX) / resolution, (maxZ - minZ) / resolution);
  const width = Math.max(1, Math.ceil((maxX - minX) / cell));
  const height = Math.max(1, Math.ceil((maxZ - minZ) / cell));
  const data = new Float32Array(width * height * 4);
  let wetCells = 0, highDryCells = 0, offLandCells = 0;
  for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
    const x = minX + (col + .5) * cell, z = minZ + (row + .5) * cell;
    const index = zones.findIndex(({ box, rings }) => x >= box.min.x && x <= box.max.x && z >= box.min.y && z <= box.max.y && containsXZ(x, z, rings));
    if (index < 0) continue;
    const dryPoint = snapshot.depthState==='estimated' && snapshot.depthM===0 || snapshot.depthState==='range_only' && snapshot.depthRangeM?.[1]===0;
    if (dryPoint && Math.floor((point.x-minX)/cell)===col && Math.floor((point.y-minZ)/cell)===row) continue;
    const floor = gradeAt(x, z), zone = zones[index];
    if (!Number.isFinite(floor)) { offLandCells++; continue; }
    if (floor >= zone.high) { highDryCells++; continue; }
    data.set([zone.low, zone.high, floor, index + 1], (row * width + col) * 4);
    wetCells++;
  }
  return { zones, data, width, height, cell, minX, minZ, wetCells, highDryCells, offLandCells };
}

const sampling = `
  uniform sampler2D floodColumns;
  uniform vec4 floodBounds;
  vec4 localFlood(vec2 xz) {
    vec2 uv = (xz - floodBounds.xy) / floodBounds.zw;
    if (min(uv.x,uv.y) < 0.0 || max(uv.x,uv.y) >= 1.0) return vec4(0.);
    return texture2D(floodColumns, uv);
  }`;
const texture = (data, w, h) => {
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false; tex.needsUpdate = true;
  return tex;
};

// Close exposed columns at the edge of a raised street surface down to the actual
// terrain. One batch covers the mask; building depth still occludes the water.
function streetWaterSides(field, gradeAt) {
  const {data,width,height,cell,minX,minZ}=field;
  const vertices=[],colors=[];
  const top=new THREE.Color(),bottom=new THREE.Color();
  function edge(x1,z1,x2,z2,head,floor) {
    const a=Math.min(head,gradeAt(x1,z1)??floor), b=Math.min(head,gradeAt(x2,z2)??floor);
    if(head-Math.min(a,b)<.025)return;
    top.set(depthColorCm(Math.max(.01,head-floor)*100));
    bottom.copy(top).multiplyScalar(.59);
    const y=head+.025;
    vertices.push(x1,a,z1,x2,b,z2,x2,y,z2,x1,a,z1,x2,y,z2,x1,y,z1);
    for(const color of [bottom,bottom,top,bottom,top,top])colors.push(color.r,color.g,color.b);
  }
  for(let row=0;row<height;row++) for(let col=0;col<width;col++){
    const i=4*(row*width+col);
    if(data[i+3]===0)continue;
    const head=data[i],floor=data[i+2];
    if(head<=floor)continue;
    const x=minX+col*cell,z=minZ+row*cell;
    if(!col || !data[i-1])edge(x,z,x,z+cell,head,floor);
    if(col===width-1 || !data[i+7])edge(x+cell,z+cell,x+cell,z,head,floor);
    if(!row || !data[i-4*width+3])edge(x+cell,z,x,z,head,floor);
    if(row===height-1 || !data[i+4*width+3])edge(x,z+cell,x+cell,z+cell,head,floor);
  }
  if(!vertices.length)return null;
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  const mat=new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity:.66,side:THREE.DoubleSide,depthWrite:false});
  mat.forceSinglePass=true;
  const mesh=new THREE.Mesh(geo,mat);mesh.renderOrder=4.9;return mesh;
}

export function createInundation() {
  const empty = texture(new Float32Array(4), 1, 1);
  const columns = { value: empty }, bounds = { value: new THREE.Vector4(0, 0, 1, 1) };
  let field = null;
  const roadMode={value:0}, highlight={value:1}, rainFilm={value:0}, cellM={value:1};
  const seconds={value:0}, sky={value:new THREE.Color(0x86a8b9)};
  function clear() {
    if (columns.value !== empty) columns.value.dispose();
    columns.value = empty; field = null; roadMode.value=0;
  }
  function attach(material, layer='ground') {
    const compile = material.onBeforeCompile.bind(material);
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + '-inland-columns-v2-' + layer;
    material.onBeforeCompile = (shader, renderer) => {
      compile(shader, renderer);
      Object.assign(shader.uniforms, { floodColumns: columns, floodBounds: bounds, roadMode, rainFilm, cellM });
      shader.vertexShader = 'varying vec3 floodWorld;\n' + shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\nfloodWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = 'varying vec3 floodWorld;uniform float roadMode,rainFilm,cellM;\n' + sampling + '\n' + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        vec4 fcol = localFlood(floodWorld.xz);
        ${layer==='pavement'?'if(roadMode>.5) diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(.70,.78,.83),rainFilm);':''}
        ${layer==='wall'?`if(roadMode>.5 && fcol.a<.5){
          vec2 e=vec2(cellM*1.65,0.);
          vec4 a=localFlood(floodWorld.xz+e.xy),b=localFlood(floodWorld.xz-e.xy);
          vec4 c=localFlood(floodWorld.xz+e.yx),d=localFlood(floodWorld.xz-e.yx);
          if(a.a>.5)fcol=a;else if(b.a>.5)fcol=b;else if(c.a>.5)fcol=c;else if(d.a>.5)fcol=d;
        }`:''}
        if (fcol.a > 0.5 && floodWorld.y < fcol.y + 0.045) {
          float confirmed = 1.0 - smoothstep(fcol.x, max(fcol.x + .01, fcol.y), floodWorld.y);
          diffuseColor.rgb *= mix(vec3(.65,.75,.85), vec3(.29,.46,.67), confirmed);
          float contact = (1.0-smoothstep(.015,.085,abs(floodWorld.y-fcol.y))) * smoothstep(.04,.12,fcol.y-fcol.z);
          diffuseColor.rgb = mix(diffuseColor.rgb,vec3(.26,.58,.87),contact*.83);
        }`);
      if(layer==='pavement')shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor*=mix(1.0,.50,rainFilm*roadMode);');
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>', `
        if(fcol.a>.5 && floodWorld.y<fcol.y+.045) {
          float seam=1.-smoothstep(.012,.070,abs(fcol.y-floodWorld.y));
          outgoingLight*=mix(.63,1.,smoothstep(fcol.y-.20,fcol.y,floodWorld.y));
          outgoingLight=mix(outgoingLight,vec3(.17,.41,.76),.52*seam);
        }
        #include <opaque_fragment>`);
    };
    return material;
  }
  function update(features, project, groundAt, point, snapshot, group, roadField=null) {
    clear();
    field = roadField || rasterizeFlood(features, project, groundAt, point, snapshot);
    if (!field) return;
    const { data, width, height, cell, minX, minZ, zones } = field;
    roadMode.value=field.sampleRoad ? 1 : 0;cellM.value=cell;
    columns.value = texture(data, width, height);
    bounds.value.set(minX, minZ, width * cell, height * cell);
    if(roadField?.wetCells){const sides=streetWaterSides(roadField,groundAt);if(sides)group.add(sides);}
    zones.forEach(({ box, high, low, maxDepth }, index) => {
      const levels = high - low > .015 ? [low, high] : [high];
      for (const head of levels) {
        const uncertain = levels.length > 1 && head === high;
        const geo = new THREE.PlaneGeometry(box.max.x-box.min.x, box.max.y-box.min.y).rotateX(-Math.PI / 2);
        const mat = new THREE.ShaderMaterial({
          uniforms: { floodColumns: columns, floodBounds: bounds, waterTime:seconds, skyTint:sky, roadMode, highlight, cellM, zoneId: { value: index+1 }, head: { value: head },
            band: { value: uncertain ? 1 : 0 }, tint: { value: new THREE.Color(depthColorCm(maxDepth*100)) },
            depthColors:{value:districtDepthBands.map(b=>new THREE.Color(b.color))} },
          transparent:true, depthWrite:false, side:THREE.DoubleSide,
          vertexShader:`varying vec3 worldPt; void main(){vec4 p=modelMatrix*vec4(position,1.);worldPt=p.xyz;gl_Position=projectionMatrix*viewMatrix*p;}`,
          fragmentShader:sampling + `
            uniform float zoneId,head,band,waterTime,roadMode,highlight,cellM; uniform vec3 tint,skyTint,depthColors[${districtDepthBands.length}]; varying vec3 worldPt;
            void main(){
              vec4 c=localFlood(worldPt.xz); float depth=head-c.z;
              if(abs(floor(c.a+.001)-zoneId)>.1 || depth<=0. || (roadMode>.5 && band<.5 && c.x<=c.z)) discard;
              float edge=1.-smoothstep(.025,.19,depth);
              vec2 p=worldPt.xz; float t=waterTime;
              float wave=(sin(dot(p,vec2(.85,1.7))+t*.87+.8*sin(p.x*.68))+sin(dot(p,vec2(2.14,-.79))-t*1.3)+sin(dot(p,vec2(.19,3.6))+t*.53))/3.;
              float resolution=1.-smoothstep(.20,1.4,max(fwidth(p.x),fwidth(p.y)));
              float ripple=resolution*wave*.008;
              float hatch=smoothstep(.72,1.,sin((worldPt.x+worldPt.z)*1.4)*.5+.5);
              vec3 ink=tint;
              float grazing=pow(1.-clamp(normalize(cameraPosition-worldPt).y,0.,1.),3.);
              ink=mix(ink,skyTint*.76,grazing*.39);
              ink=mix(ink,vec3(.54,.78,.96),edge*.55 + band*hatch*.10);
              float alpha=mix(.55,.20+hatch*.18,band);
              if(roadMode>.5){
                ${depthBandShader('ink','depthColors','depth*100.0')}
                float surfaceLight=sin(p.x*1.76+sin(p.y*1.08))*.45+sin(p.y*2.03+p.x*.57)*.55;
                ink=mix(ink,skyTint*.73,grazing*.23)+vec3(.009,.015,.018)*resolution*smoothstep(.27,.91,surfaceLight);
                alpha=mix(.57,.83,smoothstep(.05,1.5,depth))*(band>.5?.54:1.);
                ink=mix(ink,vec3(.69,.88,.96),hatch*band*.38);
                if(highlight>.5 && fract(c.a)>.12){
                  vec2 e=vec2(max(cellM*.52,max(fwidth(p.x),fwidth(p.y))*.95),0.);
                  float nearFlag=min(min(fract(localFlood(p+e.xy).a),fract(localFlood(p-e.xy).a)),
                                     min(fract(localFlood(p+e.yx).a),fract(localFlood(p-e.yx).a)));
                  if(nearFlag<.12){ink=mix(vec3(.014,.087,.30),vec3(.79,.90,1.),step(.54,fract((p.x+p.y)*.37)));alpha=.99;}
                }
              }
              gl_FragColor=vec4(ink+(roadMode>.5?0.:ripple),alpha);
              #include <colorspace_fragment>
            }`
        });
        const mesh = new THREE.Mesh(geo,mat);
        mesh.position.set((box.min.x+box.max.x)/2,head+.025,(box.min.y+box.max.y)/2);
        mesh.renderOrder=uncertain ? 6 : 5; group.add(mesh);
      }
    });
  }
  return { attach, update, clear, currentField:()=>field, setRain(mm){rainFilm.value=Math.min(1,mm/60);}, setHighlight(on){highlight.value=on?1:0;},  setAppearance(t,color) { seconds.value=t;if(color) sky.value.copy(color); }, read() { return { wetCells: field?.wetCells || 0,
    highDryCells: field?.highDryCells || 0, offLandCells: field?.offLandCells || 0, cellSizeM: field?.cell || null,
    zones: field?.zones.length || 0, newRoadCells:field?.newRoadCells || 0, maskHash:field?.maskHash || null, compareAt:field?.compareAt || null, highlight:!!highlight.value }; }, dispose() { clear(); empty.dispose(); } };
}
