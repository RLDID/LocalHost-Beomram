import * as THREE from 'three';

// Periodic value noise for a cloud layer. Generate one small, single-channel tile per city view.
function cloudTexture() {
  const side = 128, data = new Uint8Array(side * side);
  function sample(x, y, cells) {
    const seed = (ix, iy) => {
      const id = ((iy % cells) * cells + ix % cells + cells * cells) | 0;
      let h = Math.imul(id ^ 19349663, 1597334677);
      h = Math.imul(h ^ (h >>> 13), 2246822519);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const px = x * cells / side, py = y * cells / side;
    const i = Math.floor(px), j = Math.floor(py);
    const sx = px - i, sy = py - j;
    const u = sx * sx * (3 - 2 * sx), v = sy * sy * (3 - 2 * sy);
    const lower = (1 - u) * seed(i, j) + u * seed(i + 1, j);
    const upper = (1 - u) * seed(i, j + 1) + u * seed(i + 1, j + 1);
    return (1 - v) * lower + v * upper;
  }
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      data[y * side + x] = Math.round(255 * (
        .52 * sample(x, y, 6) + .29 * sample(x, y, 12) + .14 * sample(x, y, 24) + .05 * sample(x, y, 48)
      ));
    }
  }
  const texture = new THREE.DataTexture(data, side, side, THREE.RedFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// A triangle at the far depth replaces a six-face cube. The world-space ray rotates with
// the camera but ignores translation. Covered pixels can fail the city's existing depth test.
export function createCoastalSky(scene, horizon, nightMix) {
  const clouds = cloudTexture();
  const uniforms = {
    cloudTile: { value: clouds }, horizon: { value: horizon }, night: nightMix,
    sunDirection: { value: new THREE.Vector3() }, storm: { value: 0 }, scenarioSky: { value: true },
    zenith: { value: new THREE.Color() }
  };
  const material = new THREE.ShaderMaterial({
    uniforms, depthWrite: false, toneMapped: false,
    vertexShader: `
      varying vec3 skyRay;
      void main() {
        vec2 slope = (position.xy + projectionMatrix[2].xy) / vec2(projectionMatrix[0][0], projectionMatrix[1][1]);
        skyRay = (vec4(slope, -1.0, 0.0) * viewMatrix).xyz;
        gl_Position = vec4(position.xy, 1.0, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 horizon, zenith, sunDirection;
      uniform float night, storm;
      uniform bool scenarioSky;
      uniform sampler2D cloudTile;
      varying vec3 skyRay;
      void main() {
        vec3 ray = normalize(skyRay);
        float elevation = max(ray.y, 0.0);
        float inlandHaze = smoothstep(-.85, .045, ray.y);
        vec3 sky = mix(horizon * .73, horizon, inlandHaze);
        sky = mix(sky, zenith, smoothstep(0.0,.82,elevation));
        float facingSun = max(0.0, dot(ray, sunDirection));
        float sunlit = (1.0 - night) * (1.0 - storm) * smoothstep(-.08,.07,sunDirection.y);
        if (scenarioSky) sky += vec3(.43,.30,.16) * sunlit * (pow(facingSun,16.0) * .36 + smoothstep(.9992,.9998,facingSun));
        if (scenarioSky && ray.y > -.015) {
          vec2 canopy = ray.xz / (.26 + elevation);
          float shape = texture2D(cloudTile, canopy * .24).r;
          float detail = texture2D(cloudTile, canopy * .62 + vec2(.34,.51)).r;
          float density = .73 * shape + .27 * detail;
          float cover = smoothstep(mix(.55,.10,storm), mix(.75,.57,storm), density);
          cover *= smoothstep(-.015,.11,ray.y);
          vec3 clearCloud = mix(vec3(.69,.77,.83),vec3(.047,.066,.10),night);
          vec3 rainCloud = mix(vec3(.10,.145,.19),vec3(.016,.026,.047),night);
          vec3 shade = mix(clearCloud, rainCloud, storm) * mix(1.22,.72,density);
          sky = mix(sky, shade, cover * mix(.67,.93,storm));
        }
        gl_FragColor = vec4(sky,1.0);
        #include <colorspace_fragment>
      }`
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0],3));
  const sky = new THREE.Mesh(geometry, material);
  sky.name = 'Coastal sky';
  sky.frustumCulled = false;
  sky.renderOrder = Number.MAX_SAFE_INTEGER;
  scene.add(sky);
  return {
    uniforms,
    dispose() { sky.removeFromParent(); geometry.dispose(); material.dispose(); clouds.dispose(); }
  };
}
