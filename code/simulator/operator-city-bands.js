import * as THREE from 'three';
import { readAreas } from './guardian-overlay-geometry.js';

function fill(color, opacity) {
  return new THREE.MeshBasicMaterial({color,opacity,transparent:true,depthTest:false,
    depthWrite:false,side:THREE.DoubleSide,toneMapped:false});
}

function sides(outline, bottom, top) {
  const edges = outline.getAttribute('position'), vertices = [];
  for (let i=0; i<edges.count; i+=2) {
    const a = new THREE.Vector3().fromBufferAttribute(edges,i);
    const b = new THREE.Vector3().fromBufferAttribute(edges,i+1);
    vertices.push(a.x,a.y+bottom,a.z, b.x,b.y+bottom,b.z, a.x,a.y+top,a.z,
      a.x,a.y+top,a.z, b.x,b.y+bottom,b.z, b.x,b.y+top,b.z);
  }
  return new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
}

// The owning city disposes the extent group's meshes and materials before each update.
export function createOperatorBands(group) {
  let status = '구역 자료 없음', summaries = [], targetMeshes = [], outlines = [], selected = null;

  function reset() {
    status='구역 자료 없음'; summaries=[]; targetMeshes=[]; outlines=[]; selected=null;
  }

  function update(extent, surface) {
    reset();
    const result = readAreas(extent);
    status = result.status;
    for (const area of result.areas) {
      const [lo,hi] = area.rangeM;
      const summary = {id:area.id, name:area.name, rangeM:[lo,hi], color:area.color, rendered:false, groundElevationM:null};
      summaries.push(summary);
      for (const part of area.parts) {
        const patch = surface?.drapeLandPolygon(part.rings.map(r => r.map(p => [p.lon,p.lat])));
        if (!patch) continue;
        patch.computeBoundingBox();
        const floor = patch.boundingBox.min.y + surface.referenceElevationM;
        const ceiling = patch.boundingBox.max.y + surface.referenceElevationM;
        const prev = summary.groundElevationM;
        summary.groundElevationM = prev ? [Math.min(prev[0],floor),Math.max(prev[1],ceiling)] : [floor,ceiling];
        summary.rendered = true;
        const edge = new THREE.EdgesGeometry(patch,180);
        const add = (geometry,material,offset,order) => {
          const mesh = new THREE.Mesh(geometry,material);
          mesh.position.y = offset; mesh.renderOrder = order; mesh.userData.areaId = area.id;
          group.add(mesh); targetMeshes.push(mesh);
        };
        // Draw the projected footprint through city roofs so a registered area is selectable
        // even when the input polygon overlaps a building. The flood heights stay on the DEM.
        add(patch,fill(area.color,lo>0 ? .65 : .26),lo,20);
        if (lo>0) add(sides(edge,0,lo),fill(area.color,.66),0,21);
        if (hi>lo) {
          add(sides(edge,lo,hi),fill(area.color,.36),0,22);
          add(patch,fill(area.color,.22),hi,23);
        }
        const line = new THREE.LineSegments(edge, new THREE.LineBasicMaterial({color:area.color,depthTest:false,depthWrite:false,toneMapped:false}));
        line.position.y=hi; line.renderOrder=24; group.add(line);
        outlines.push({line,id:area.id,color:area.color});
      }
    }
  }

  function select(id) {
    selected = summaries.find(a => a.id === id)?.id ?? null;
    for (const {line,id:areaId,color} of outlines) line.material.color.set(areaId===selected ? '#fff2c9' : color);
    return selected;
  }
  const hit = raycaster => raycaster.intersectObjects(targetMeshes,false)[0] ?? null;
  return {update,reset,select,hit,
    read() { return {status,selected,areas:summaries.map(a=>({...a,rangeM:[...a.rangeM],groundElevationM:a.groundElevationM && [...a.groundElevationM]}))}; }
  };
}
