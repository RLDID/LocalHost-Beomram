// All coordinates and hydraulic heads are metres in the caller's local scene datum.
export function createRoadDomain(grid, groundAt) {
  if (!grid || typeof groundAt !== 'function') return null;
  const {width, height, cell, minX, minZ, spans, sections, inlet} = grid;
  const count = width * height;
  if (![width,height].every(v => Number.isInteger(v) && v > 0) || count > 262144 ||
      ![minX,minZ,cell].every(Number.isFinite) || cell <= 0 || !Array.isArray(spans) ||
      !Array.isArray(sections) || !sections.length || sections.length > 254 ||
      !sections.every(s=>s && typeof s.name==='string' && typeof s.road==='boolean') ||
      !Array.isArray(inlet) || inlet.length !== 2 || !inlet.every(Number.isFinite)) return null;
  const section = new Uint8Array(count), floor = new Float64Array(count).fill(NaN);
  function indexAt(x,z) {
    const col=Math.floor((x-minX)/cell), row=Math.floor((z-minZ)/cell);
    return col>=0 && col<width && row>=0 && row<height ? row*width+col : -1;
  }
  for (const span of spans) {
    if (!Array.isArray(span) || span.length!==3 || !span.every(Number.isInteger)) return null;
    const [start,length,id]=span;
    if (start<0 || length<1 || start+length>count || id<1 || id>sections.length) return null;
    for (let i=start;i<start+length;i++) {
      if(section[i])return null;
      section[i]=id;
      const y=groundAt(minX+(i%width+.5)*cell,minZ+(Math.floor(i/width)+.5)*cell);
      if(Number.isFinite(y))floor[i]=y;
    }
  }
  const seed=indexAt(...inlet);
  if (!section[seed] || !Number.isFinite(floor[seed])) return null;
  const queue=new Int32Array(count);
  function neighbors(i,visit) {
    if(i%width>0)visit(i-1);
    if(i%width+1<width)visit(i+1);
    if(i>=width)visit(i-width);
    if(i+width<count)visit(i+width);
  }
  // Only enter cells connected to the inlet through submerged passable neighbours.
  // This also keeps a lower but disconnected pocket dry behind a ridge or wall.
  function reached(head, reach) {
    const steps=new Int32Array(count).fill(-1);
    if(floor[seed]>=head) return steps;
    let first=0,tail=1; queue[0]=seed;steps[seed]=0;
    while(first<tail) {
      const i=queue[first++],next=steps[i]+1;
      if(next*cell>reach)continue;
      neighbors(i,j=>{
        if(steps[j]>=0 || !section[j] || !Number.isFinite(floor[j]) || floor[j]>=head)return;
        steps[j]=next;queue[tail++]=j;
      });
    }
    return steps;
  }
  function solve(spec) {
    if(!spec || ![spec.lower,spec.upper,spec.reach].every(Number.isFinite) || spec.upper<spec.lower || spec.reach<0)return null;
    const upper=reached(spec.upper,spec.reach);
    return {spec,upper,lower:spec.lower===spec.upper?upper:reached(spec.lower,spec.reach)};
  }
  function depths(solution,i,y) {
    if(!solution)return null;
    const {lower,upper,spec}=solution;
    return [lower[i]>=0?Math.max(0,spec.lower-y):0,upper[i]>=0?Math.max(0,spec.upper-y):0];
  }
  function frame(step) {
    const now=solve(step.current);
    const before=Date.parse(step.compareAt)<Date.parse(step.validAt) ? solve(step.previous) : null;
    const data=new Float32Array(count*4);
    const changed=new Uint8Array(count);
    let wetCells=0,newRoadCells=0,highDryCells=0, maskHash=2166136261;
    if(now) for(let i=0;i<count;i++) {
      if(!section[i] || !Number.isFinite(floor[i]))continue;
      if(now.upper[i]<0){if(floor[i]>=now.spec.upper)highDryCells++;continue;}
      wetCells++;
      const newRoad=!!before && before.upper[i]<0 && now.lower[i]>=0 && sections[section[i]-1].road===true;
      if(newRoad){changed[i]=1;newRoadCells++;}
      maskHash=Math.imul(maskHash^(2*i+Number(newRoad)),16777619)>>>0;
      data.set([now.lower[i]>=0?now.spec.lower:floor[i],now.spec.upper,floor[i],newRoad?1.25:1],i*4);
    }
    const zones=wetCells?[{box:{min:{x:minX,y:minZ},max:{x:minX+width*cell,y:minZ+height*cell}},
      low:now.spec.lower,high:now.spec.upper,maxDepth:now.spec.upper-floor[seed]}]:[];
    function sample(x,z,ground) {
      const i=indexAt(x,z);
      if(i<0 || !section[i])return null;
      const segment=sections[section[i]-1];
      const pair=Number.isFinite(floor[i]) && Number.isFinite(ground) && !step.withholdPoint ? depths(now,i,ground) : null;
      const prior=pair?depths(before,i,ground):null;
      let change='unknown';
      if(pair) {
        if(pair[1]===0)change='dry';
        else if(!prior)change='no-comparison';
        else if(changed[i] && pair[0]>0 && prior[1]===0)change='new-road';
        else if(prior[1]===0 && pair[0]>0)change=segment.road?'wet':'new-access';
        else if(prior[0]>0 && pair[0]>prior[1])change='rising';
        else if(pair[0]!==pair[1] || prior[0]!==prior[1])change='overlap';
        else change='already-wet';
      }
      return {name:segment.name,road:segment.road,change,depths:pair,previousDepths:prior,compareAt:step.compareAt};
    }
    return {data,zones,width,height,cell,minX,minZ,wetCells,highDryCells,offLandCells:0,newRoadCells,maskHash:maskHash.toString(16),
      scenarioId:step.scenarioId,validAt:step.validAt,compareAt:step.compareAt,known:!!now,sampleRoad:sample};
  }
  return {frame};
}
