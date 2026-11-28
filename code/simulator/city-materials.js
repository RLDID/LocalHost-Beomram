const PATTERNS = ['curtain-wall', 'apartment-pairs', 'shopfront', 'masonry-ribbon', 'glazed-podium-guestrooms', 'small-bays'];
const FINISHES = {
  limestone:{group:0,walls:[0xe0bc92,0xdba779,0xd9c7a4],roofs:[0x9e9685,0xb5aa93]},
  brick:{group:1,walls:[0xb96342,0xa95036,0xbb7954],roofs:[0x855f50,0x756959]},
  plaster:{group:2,walls:[0xa3c1ae,0xe4aa91,0xb0cbd2,0xd7b2b8,0xe1c68c],roofs:[0x84968b,0x8f9c9d]},
  glass:{group:3,walls:[0x70aeb1,0x7eb4ae,0x7c9ead],roofs:[0x566e76,0x687d7f]},
  podium:{group:4,walls:[0xffffff],roofs:[0x536069]},
  frontage:{group:5,walls:[0xd9b787],roofs:[0x748385]},
};

// Finishes are display assumptions unless the caller supplies a recognised OSM material.
// Use two independent parts of the ID hash so all nearby towers do not acquire the same roof and facade.
export function buildingFinish(props, kind, floors, seed) {
  const tag=String(props['building:material'] || props.material || '').toLowerCase();
  const id=Math.floor(seed*4294967296)>>>0;
  let bits=Math.imul(id^(id>>>16),0x45d9f3b);
  bits=Math.imul(bits^(bits>>>16),0x45d9f3b)>>>0;
  const pick=(bits>>>12)%100;
  let name;
  if(props.display_roof_style==='frontage-service-roof')name='frontage';
  else if(kind===4)name='podium';
  else if(/brick/.test(tag))name='brick';
  else if(/glass/.test(tag))name='glass';
  else if(/stone|granite|limestone|sandstone/.test(tag))name='limestone';
  else if(/plaster|stucco/.test(tag))name='plaster';
  else if(kind===0)name='glass';
  else if(kind===1 && floors>=8)name=pick<50?'plaster':'limestone';
  else name=pick<36?'brick':pick<72?'plaster':'limestone';
  const finish=FINISHES[name];
  if (props.display_facade_style === 'coastal-curtain-wall') return {name:'glass',group:3,wall:0x7997b1,roof:0x626d76};
  return {name, group:finish.group, wall:finish.walls[(bits>>>2)%finish.walls.length], roof:finish.roofs[(bits>>>23)%finish.roofs.length]};
}

export function facadeProfile(feature, type, floorCount) {
  const props = feature.properties || {};
  const coordinates = feature.geometry?.coordinates?.[0]?.[0];
  const id = String(props.osm_id ?? feature.id ?? coordinates ?? 'building');
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  const seed = (hash >>> 0) / 4294967296;
  let kind = type;
  if (type === 3) {
    if (floorCount >= 8) kind = seed < .43 ? 0 : seed < .75 ? 1 : 3;
    else if (floorCount <= 3) kind = seed < .60 ? 5 : 3;
  }
  const width = [2.18, 4.8, 3.25, 3.7, 2.3, 3.7][kind];
  return { kind, name: PATTERNS[kind], seed, bayWidth: width * (.91 + .19 * seed) };
}

// The caller marks the reference tower. All other window patterns and occupancy are illustrative.
// Exterior reference: https://www.hotelrating.or.kr/hotel?applySno=10000860&hotelSno=1403
export function paintFacades(shader) {
  const varyings = 'varying vec4 vFacadeUv; varying vec2 vBuildingXZ; flat varying float vFacadeKind; flat varying float vFacadeSeed; flat varying float vFacadeFinish;';
  shader.vertexShader = shader.vertexShader.replace('#include <common>',
    '#include <common>\nattribute vec4 facadeUv; attribute float facadeKind; attribute float facadeSeed; attribute float facadeFinish;\n' + varyings)
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFacadeUv=facadeUv; vFacadeKind=facadeKind; vFacadeSeed=facadeSeed; vFacadeFinish=facadeFinish; vBuildingXZ=position.xz;');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
    ${varyings}
    float paneEdge(float a,float b,float x,float blur){return smoothstep(a-blur,a+blur,x)*(1.0-smoothstep(b-blur,b+blur,x));}
    float roomNoise(vec2 id,float seed){
      // Integer IDs keep every fragment of a window on the same occupancy/curtain decision.
      uvec2 roomId=uvec2(ivec2(id));
      uint h=(roomId.x*0x8da6b343u)^(roomId.y*0xd8163841u)^(uint(seed*65535.0)*0xcb1ab31fu);
      h^=h>>16u; h*=0x7feb352du; h^=h>>15u; h*=0x846ca68bu; h^=h>>16u;
      return float(h & 65535u)/65536.0;
    }`);
  shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
    float cityGlass=0.0; float cityLitFraction=0.15; float cityNightTemperature=0.24;
    float cityCornerTrim=0.0;
    vec2 gridCoord=vec2(vFacadeUv.x+vFacadeSeed*23.0,vFacadeUv.y);
    vec2 room=floor(gridCoord), cell=fract(gridCoord);
    if(vFacadeKind>-.5){
      vec2 aa=clamp(fwidth(gridCoord)*.65,vec2(.006),vec2(.16));
      float grain=roomNoise(room,vFacadeSeed);
      float divider=paneEdge(.47,.51,cell.x,aa.x);
      float band=paneEdge(.025,.115,cell.y,aa.y);
      float broad=paneEdge(.05,.95,cell.x,aa.x)*paneEdge(.11,.89,cell.y,aa.y);
      vec3 reflecting=mix(vec3(.11,.23,.27),vec3(.43,.64,.66),grain*.42+vFacadeUv.w*.45);
      if(vFacadeKind>3.5 && vFacadeKind<4.5){
        bool guest=vFacadeUv.y>=6.0;
        float extent=paneEdge(.036,.964,cell.x,aa.x)*paneEdge(guest?.13:.20,guest?.93:.84,cell.y,aa.y);
        float transom=paneEdge(guest?.66:.63,guest?.70:.67,cell.y,aa.y);
        cityGlass=extent*(1.0-.79*transom)*(1.0-.63*divider);
        vec3 glass=mix(vec3(.047,.102,.149),vec3(.13,.235,.318),grain*.39+vFacadeUv.w*.51);
        vec3 frame=guest?vec3(.030,.044,.053):vec3(.023,.027,.030);
        if(!guest)glass=mix(vec3(.073,.15,.16),vec3(.22,.30,.28),grain*.63);
        diffuseColor.rgb=mix(frame,glass,cityGlass);
        float corners=(1.0-smoothstep(.014,.028,vFacadeUv.z))+smoothstep(.969,.980,vFacadeUv.z);
        cityCornerTrim=corners*(guest?1.0:.08);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.55,.37,.20),corners*(guest?.84:.18));
        cityGlass*=1.0-corners*.8;
        cityLitFraction=guest?.52:.84; cityNightTemperature=guest?.81:.61;
      }else if(vFacadeKind<.5){
        cityGlass=broad*(1.0-.68*divider);
        diffuseColor.rgb*=mix(vec3(.62,.69,.70),reflecting,cityGlass);
        cityLitFraction=.29; cityNightTemperature=.74;
      }else if(vFacadeKind<1.5){
        float pair=paneEdge(.09,.43,cell.x,aa.x)+paneEdge(.50,.85,cell.x,aa.x);
        float stair=step(.82,fract((room.x+vFacadeSeed*6.0)/5.0));
        cityGlass=pair*paneEdge(.24,.76,cell.y,aa.y)*(1.0-.88*stair);
        diffuseColor.rgb*=mix(vec3(1.0,.99,.946),reflecting*.85,cityGlass);
        diffuseColor.rgb*=1.0-.14*band*(1.0-stair);
        cityLitFraction=.19; cityNightTemperature=.18;
      }else if(vFacadeKind<2.5){
        cityGlass=broad*(1.0-.75*divider);
        diffuseColor.rgb*=mix(vec3(.91,.89,.85),reflecting,cityGlass);
        diffuseColor.rgb*=1.0-.27*band;
        cityLitFraction=.24; cityNightTemperature=.39;
      }else if(vFacadeKind<4.5){
        cityGlass=paneEdge(.09,.91,cell.x,aa.x)*paneEdge(.27,.72,cell.y,aa.y)*(1.0-.70*divider);
        diffuseColor.rgb*=mix(vec3(.96,.96,.94),reflecting*.85,cityGlass);
        diffuseColor.rgb*=1.0-.13*band;
        cityLitFraction=.23; cityNightTemperature=.30;
      }else{
        float stagger=step(.84,fract(room.x*.382+vFacadeSeed));
        cityGlass=paneEdge(.18,.76,cell.x,aa.x)*paneEdge(.26,.81,cell.y,aa.y)*(1.0-.74*stagger);
        diffuseColor.rgb*=mix(vec3(.99,.95,.91),reflecting*.82,cityGlass);
        cityLitFraction=.20; cityNightTemperature=.14;
      }
      if(vFacadeUv.y<.95 && (vFacadeKind<.5 || (vFacadeKind>1.5 && vFacadeKind<3.5))){
        cityGlass=broad*(1.0-.68*divider);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.17,.29,.30),cityGlass*.58);
        cityLitFraction=.74;
      }
      vec2 metres=vec2(vFacadeUv.x*3.05,vFacadeUv.y*3.);
      if(vFacadeFinish<1.5){
        bool brick=vFacadeFinish>.5;
        vec2 unit=metres/(brick?vec2(.45,.19):vec2(1.55,.81));
        unit.x+=mod(floor(unit.y),2.)*.5;
        vec2 edge=min(fract(unit),1.-fract(unit)), filterWidth=clamp(fwidth(unit),vec2(.001),vec2(.5));
        float edgeX=1.-smoothstep(.018,.034+filterWidth.x*.55,edge.x);
        float edgeY=1.-smoothstep(.019,.037+filterWidth.y*.55,edge.y);
        float detail=1.-smoothstep(.24,1.32,max(fwidth(unit.x),fwidth(unit.y)));
        float seam=max(edgeX,edgeY), block=roomNoise(floor(unit),vFacadeSeed);
        diffuseColor.rgb*=1.+(1.-cityGlass)*detail*((block-.5)*(brick?.21:.11)+seam*(brick?.39:-.21));
      }else if(vFacadeFinish<2.5){
        // Painted plaster has broad colour and a fine storey cornice; it has no masonry mortar.
        float cornice=paneEdge(.016,.072,cell.y,aa.y);
        diffuseColor.rgb*=1.+cornice*(1.-cityGlass)*.22;
      }else if(vFacadeFinish<3.5){
        float skyBand=.5+.5*sin(gridCoord.x*.20+vFacadeUv.w*3.5+vFacadeSeed*9.);
        diffuseColor.rgb*=mix(vec3(1.),vec3(.84,1.13,1.12)*(.86+.29*skyBand),cityGlass);
      }else if(vFacadeFinish>4.5){
        float course=paneEdge(.055,.23,cell.y,aa.y);
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.16,.245,.23),course*.70);
      }
    }else{
      vec2 roofTile=vBuildingXZ/(vFacadeFinish>4.5?5.4:3.);
      vec2 g=min(fract(roofTile),1.-fract(roofTile));
      float width=max(fwidth(roofTile.x),fwidth(roofTile.y));
      float joint=(1.-smoothstep(.002,.012+width*.45,min(g.x,g.y)))*(1.-smoothstep(.11,.54,width));
      diffuseColor.rgb*=1.-joint*.20;
    }`);
}

/** Exclude service alleys and dedicated pedestrian ways from schematic centre-line paint. */
export function streetProfile(properties = {}) {
  const highway = properties.highway || '';
  const walk = /footway|path|steps|pedestrian|cycleway|corridor/.test(highway);
  const main = /^(primary|secondary|trunk|tertiary)(?:_link)?$/.test(highway);
  const widthTag = String(properties.width ?? '').match(/^(\d+(?:\.\d+)?)\s*(?:m)?$/i);
  const widthM = widthTag ? Number(widthTag[1]) : null;
  const lanes = /^\d+$/.test(String(properties.lanes)) ? Number(properties.lanes) : 0;
  const serviceWidth = properties.service === 'alley' ? 3.2 : properties.service === 'parking_aisle' ? 3 : 3.8;
  const nominal = walk ? (highway === 'pedestrian' ? 4.2 : 2.35) : main ? 10 : highway === 'service' ? serviceWidth : 5.8;
  const width = widthM > .45 && widthM < 45 ? widthM : !walk && lanes > 0 && lanes <= 8 ? lanes*3 : nominal;
  const sides = properties.sidewalk || properties['sidewalk:both'];
  const curb = sides === 'both' || sides === 'yes' ? 3.2 : sides === 'no' || sides === 'separate' ? .4 :
    walk ? .34 : main ? 2.8 : highway === 'service' ? .58 : 1.45;
  return { walk, main, width, curb,
    markings: !walk && (main || lanes >= 2) };
}

// Surface details use metre-scale world coordinates and fade before the footprints become subpixel.
export function pavementMaterial(material, paving) {
  material.customProgramCacheKey = () => paving ? 'city-pavers-v1' : 'city-asphalt-v1';
  material.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec2 cityStreet;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\ncityStreet=position.xz;');
    const appearance = paving ? `
      vec2 tile=cityStreet/vec2(.82,.45); tile.x+=.5*mod(floor(tile.y),2.); vec2 phase=fract(tile);
      vec2 edges=min(phase,1.0-phase);
      float seam=1.0-smoothstep(.022,.07+fwidth(tile.x)*.45,min(edges.x,edges.y));
      float cell=fract(sin(dot(floor(tile),vec2(95.7,237.3)))*187.4);
      diffuseColor.rgb*=1.0+detail*((cell-.5)*.23-seam*.32);`
    : `float aggregate=fract(sin(dot(floor(cityStreet*4.0),vec2(127.1,311.7)))*437.5);
       diffuseColor.rgb*=1.0+detail*(aggregate-.5)*.18;`;
    shader.fragmentShader = 'varying vec2 cityStreet;\n'+shader.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\nfloat detail=1.0-smoothstep(.12,.73,max(fwidth(cityStreet.x),fwidth(cityStreet.y)));\n'+appearance);
  };
  return material;
}

/** Subtle close-in paving and grass variation, anchored to the DEM and faded out at map scale. */
export function groundMaterial(material, mapMix) {
  material.customProgramCacheKey=()=>'mapped-city-ground-v1';
  material.onBeforeCompile=shader=>{
    shader.uniforms.cityGroundMapMix=mapMix;
    shader.vertexShader='varying vec2 groundXZ;\n'+shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ngroundXZ=position.xz;');
    shader.fragmentShader='varying vec2 groundXZ; uniform float cityGroundMapMix;\n'+shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
      float grass=smoothstep(.012,.045,diffuseColor.g-diffuseColor.r);
      vec2 tiles=groundXZ*.97;
      float near=1.-smoothstep(.28,1.14,max(fwidth(tiles.x),fwidth(tiles.y)));
      vec2 line=min(fract(tiles),1.-fract(tiles));
      float joint=1.-smoothstep(.01,.055+.48*max(fwidth(tiles.x),fwidth(tiles.y)),min(line.x,line.y));
      float tile=fract(sin(dot(floor(tiles),vec2(49.3,97.4)))*647.9);
      float lawn=sin(groundXZ.x*.32+sin(groundXZ.y*.19))*sin(groundXZ.y*.17);
      vec2 bands=groundXZ/5.7, phase=min(fract(bands),1.-fract(bands));
      float width=clamp(max(fwidth(bands.x),fwidth(bands.y)),.003,.5);
      float curb=1.-smoothstep(.012,.043+width*.45,min(phase.x,phase.y));
      diffuseColor.rgb*=1.+cityGroundMapMix*((1.-grass)*(near*((tile-.5)*.088-joint*.15)-curb*.13*(1.-smoothstep(.18,.54,width)))+grass*lawn*.13);`);
  };
}

/** Sand and water are clipped to actual masks; the wet strip models an appearance, not water depth or tide. */
export function shoreMaterial(material, ocean, time, mapMix) {
  material.customProgramCacheKey=()=>ocean?'mapped-coast-sea-v1':'mapped-coast-sand-v1';
  material.onBeforeCompile=shader=>{
    shader.uniforms.cityWaveClock=time;
    shader.uniforms.cityMapMix=mapMix;
    const varyings='varying vec2 coastXZ; varying float coastM;';
    shader.vertexShader='attribute float shoreDistance; '+varyings+'\n'+shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\ncoastXZ=position.xz; coastM=shoreDistance;');
    const pigment=ocean?`
      vec3 lagoon=mix(vec3(.107,.42,.36),vec3(.035,.235,.264),smoothstep(4.,70.,coastM));
      vec3 seawater=mix(lagoon,vec3(.024,.143,.204),smoothstep(62.,158.,coastM));
      float line=sin(coastM*1.24+.56*sin(coastXZ.x*.14)+.32*sin(coastXZ.y*.26)+cityWaveClock*.8);
      float surf=(1.-smoothstep(.7,5.8,coastM))*(.36+.46*smoothstep(.22,.93,line));
      vec3 pigment=mix(seawater,vec3(.67,.82,.75),surf);
      float ripple=sin(coastXZ.y*1.41+coastXZ.x*.39+1.3*sin(coastXZ.x*.31)+cityWaveClock*.37);
      float aa=1.-smoothstep(.11,1.4,max(fwidth(coastXZ.x),fwidth(coastXZ.y)));
      float swell=sin(coastXZ.y*.28+coastXZ.x*.091+1.6*sin(coastXZ.x*.083-coastXZ.y*.053)+cityWaveClock*.24);
      pigment*=1.+ripple*.062*aa+swell*.048*(1.-smoothstep(2.5,7.,fwidth(coastXZ.y)));
      diffuseColor.rgb=mix(diffuseColor.rgb,pigment,cityMapMix);`
    :`
      float margin=coastM+1.25*sin(coastXZ.x*.071+coastXZ.y*.081);
      float dry=smoothstep(3.,14.,margin);
      float grain=fract(sin(dot(floor(coastXZ*2.0),vec2(49.3,97.4)))*639.2);
      float aa=1.-smoothstep(.14,.8,max(fwidth(coastXZ.x),fwidth(coastXZ.y)));
      diffuseColor.rgb*=mix(vec3(1.),mix(vec3(.51,.50,.49),vec3(1.04,1.01,.96),dry)*(1.+(grain-.5)*.14*aa),cityMapMix);`;
    shader.fragmentShader=varyings+' uniform float cityWaveClock; uniform float cityMapMix;\n'+
      shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\n'+pigment);
  };
}
