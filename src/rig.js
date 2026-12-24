// Builds the Spheal rig from the sculta-exported GLB and applies a Pokémon-style
// toon look (soft 2-band cel shading, tinted shadows, rim light, inverted-hull outline).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';

export const BODY_CENTER = new THREE.Vector3(0, 0.96, 0);
const BX = 1.06, BY = 1.0, BZ = 0.96; // ellipsoid radii in glTF axes (x, y=up, z=front)

const shared = { uLight: { value: new THREE.Vector3(-0.42, 0.78, 0.58).normalize() } };

const VERT = /* glsl */`
varying vec3 vN; varying vec3 vW;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(transpose(inverse(mat3(modelMatrix))) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const FRAG = /* glsl */`
uniform vec3 uBase; uniform vec3 uShadow; uniform vec3 uRim; uniform vec3 uLight; uniform float uSpec;
varying vec3 vN; varying vec3 vW;
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(cameraPosition - vW);
  float h = dot(N, uLight);
  float lit = smoothstep(-0.04, 0.20, h);
  vec3 col = mix(uShadow, uBase, lit);
  col += vec3(0.07) * smoothstep(0.62, 0.86, h);                 // soft top-light bloom
  col *= mix(0.86, 1.0, smoothstep(0.0, 0.55, vW.y));            // ground occlusion
  float r = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  col += uRim * r * (0.18 + 0.30 * (1.0 - lit));                 // cool rim, stronger in shadow
  if (uSpec > 0.0) {
    vec3 H = normalize(uLight + V);
    float s = pow(max(dot(N, H), 0.0), 40.0);
    col = mix(col, vec3(1.0), smoothstep(0.50, 0.58, s) * uSpec);
  }
  gl_FragColor = vec4(col, 1.0);
}`;
const OVERT = /* glsl */`
attribute vec3 onormal; uniform float uWidth;
void main(){
  vec3 p = position + normalize(onormal) * uWidth;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const OFRAG = `uniform vec3 uColor; void main(){ gl_FragColor = vec4(uColor, 1.0); }`;

const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

function toon(base, shadow, rim = [0.75, 0.92, 1.0], spec = 0, decal = false) {
  return new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG,
    uniforms: { uBase: { value: v3(base) }, uShadow: { value: v3(shadow) }, uRim: { value: v3(rim) }, uSpec: { value: spec }, uLight: shared.uLight },
    polygonOffset: decal, polygonOffsetFactor: decal ? -2 : 0, polygonOffsetUnits: decal ? -2 : 0,
  });
}
function flat(color, offset = -4, depthWrite = true) {
  return new THREE.ShaderMaterial({
    vertexShader: `void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uC; void main(){ gl_FragColor = vec4(uC,1.0); }`,
    uniforms: { uC: { value: v3(color) } },
    depthWrite,
    polygonOffset: true, polygonOffsetFactor: offset, polygonOffsetUnits: offset,
  });
}
function outlineMat(color, width) {
  return new THREE.ShaderMaterial({
    vertexShader: OVERT, fragmentShader: OFRAG, side: THREE.BackSide,
    uniforms: { uColor: { value: v3(color) }, uWidth: { value: width } },
  });
}

// ---- palette (sRGB, tuned toward the official Spheal art) ----
const PAL = {
  blue:  { base: [0.47, 0.76, 0.97], shadow: [0.31, 0.52, 0.86], outline: [0.15, 0.31, 0.62] },
  cream: { base: [1.0, 0.965, 0.83], shadow: [0.93, 0.78, 0.62], outline: [0.66, 0.50, 0.36], rim: [1, 0.95, 0.8] },
  spot:  { base: [0.97, 0.99, 1.0], shadow: [0.76, 0.85, 0.97] },
  tusk:  { base: [1.0, 1.0, 0.97], shadow: [0.80, 0.84, 0.93], outline: [0.55, 0.60, 0.76] },
  earIn: { base: [0.27, 0.53, 0.86], shadow: [0.18, 0.36, 0.72] },
  apple: { base: [0.95, 0.22, 0.32], shadow: [0.66, 0.10, 0.27], outline: [0.42, 0.04, 0.14], spec: 0.9, rim: [1, 0.7, 0.75] },
  stem:  { base: [0.45, 0.25, 0.16], shadow: [0.28, 0.14, 0.12] },
  ice:   { base: [0.76, 0.94, 1.0], shadow: [0.47, 0.77, 0.96], outline: [0.23, 0.53, 0.82], spec: 0.72, rim: [1.0, 1.0, 1.0] },
  snow:  { base: [0.99, 1.0, 1.0], shadow: [0.80, 0.90, 0.99], outline: [0.54, 0.73, 0.91], rim: [1.0, 1.0, 1.0] },
};
const EYE = {
  black: [0.05, 0.07, 0.17],
  iris: [0.14, 0.24, 0.50],
  nostril: [0.12, 0.2, 0.42],
  mouthDeep: [0.70, 0.29, 0.30], // warm bright anime coral-pink interior (like Pokémon Sleep)
  tongue: [0.99, 0.64, 0.64],    // soft pastel pink tongue
};
const OUTLINE_W = 0.013;

function addOutlineNormals(geo) {
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const map = new Map(); const key = (i) => `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`;
  for (let i = 0; i < pos.count; i++) {
    const k = key(i); const s = map.get(k) || [0, 0, 0];
    s[0] += nor.getX(i); s[1] += nor.getY(i); s[2] += nor.getZ(i); map.set(k, s);
  }
  const on = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { const s = map.get(key(i)); on[i * 3] = s[0]; on[i * 3 + 1] = s[1]; on[i * 3 + 2] = s[2]; }
  geo.setAttribute('onormal', new THREE.BufferAttribute(on, 3));
}

function splitBySide(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.attributes.position, n = g.attributes.normal;
  const out = { L: { p: [], n: [] }, R: { p: [], n: [] } };
  for (let t = 0; t < p.count; t += 3) {
    const cx = (p.getX(t) + p.getX(t + 1) + p.getX(t + 2)) / 3;
    const o = cx >= 0 ? out.R : out.L;
    for (let k = 0; k < 3; k++) { o.p.push(p.getX(t + k), p.getY(t + k), p.getZ(t + k)); o.n.push(n.getX(t + k), n.getY(t + k), n.getZ(t + k)); }
  }
  const mk = (o) => { const b = new THREE.BufferGeometry(); b.setAttribute('position', new THREE.Float32BufferAttribute(o.p, 3)); b.setAttribute('normal', new THREE.Float32BufferAttribute(o.n, 3)); return b; };
  return { L: mk(out.L), R: mk(out.R) };
}
const bboxCenter = (geo) => { geo.computeBoundingBox(); return geo.boundingBox.getCenter(new THREE.Vector3()); };

// Re-project each jaw opening onto the body. A single surface carries both
// colours so the tongue cannot cross the mouth boundary as the jaw closes.
function makeSmile(holder) {
  const columns = 48, rows = 12;
  const geo = new THREE.PlaneGeometry(1, 1, columns, rows);
  const pos = geo.attributes.position;
  const mat = new THREE.ShaderMaterial({
    uniforms: { deep: { value: v3(EYE.mouthDeep) }, pink: { value: v3(EYE.tongue) } },
    vertexShader: `varying vec2 face;
      void main(){face=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 face;
      uniform vec3 deep, pink;
      void main(){
        float x=abs(2.*face.x-1.);
        float h=face.y;
        float edge=0.585-0.48*x*x;
        float aa=max(0.005,0.55*fwidth(h-edge));
        float tongue=1.-smoothstep(edge-aa,edge+aa,h);
        vec3 col=mix(deep*(1.-0.22*h),pink-vec3(0.,0.07,0.055)*h,tongue);
        gl_FragColor=vec4(col,1.);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  holder.add(mesh);
  let last = -1;
  return (opening) => {
    const amount = THREE.MathUtils.clamp(opening, 0, 1);
    mesh.visible = amount > 0.025;
    if (!mesh.visible || Math.abs(amount - last) < 0.0005) return;
    last = amount;
    const halfWidth = 0.378 * Math.min(1, 0.55 + Math.sqrt(amount));
    for (let i = 0; i <= columns; i++) {
      const u = 2 * i / columns - 1, x = halfWidth * u;
      const top = 1.202 - 0.036 * u * u;
      const lip = 1.181 - .022 * Math.sin(Math.PI * u) ** 2;
      const round = Math.sqrt(1 - u * u);
      const bottom = THREE.MathUtils.lerp(lip, 1.166, Math.min(1, amount*5)) - .346*amount*round;
      for (let j = 0; j <= rows; j++) {
        const y = top + (bottom - top) * j / rows;
        const z = BY * Math.sqrt(1 - (x / BX) ** 2 - ((y - BZ) / BZ) ** 2);
        pos.setXYZ(j * (columns + 1) + i, x, y, z + 0.005);
      }
    }
    pos.needsUpdate = true;
    geo.computeBoundingSphere();
  };
}

// Orient the actual flipper mesh by its long and wide axes, mirrored about
// the midline. Twist the broad faces towards each other before contact.
function clapRig(pivot, sign) {
  const vector = (x,y,z) => new THREE.Vector3(sign*x,y,z);
  function basis(axis, across) {
    const a = axis.normalize();
    const n = new THREE.Vector3().crossVectors(a, across).normalize();
    return new THREE.Matrix4().makeBasis(a, new THREE.Vector3().crossVectors(n,a), n);
  }
  const local = basis(vector(.847,-.407,.342), vector(.377,.914,.152)).transpose();
  const rotation = (a,b) => new THREE.Quaternion().setFromRotationMatrix(basis(a,b).multiply(local));
  const out = rotation(vector(.93,.27,.31),vector(-.3,.46,.79));
  const sweep = rotation(vector(.31,-.20,.93),vector(-.84,.42,.4));
  const meet = rotation(vector(-.13,-.63,.76),vector(-.90,.45,.19));
  const q = new THREE.Quaternion();
  return (weight, close) => {
    pivot.scale.setScalar(1 + weight * (0.14 - 0.08 * close));
    if (weight <= 0) return;
    if (close < .5) q.slerpQuaternions(out, sweep, close * 2);
    else q.slerpQuaternions(sweep, meet, close * 2 - 1);
    pivot.quaternion.slerp(q, weight);
    const p = pivot.position;
    p.x += (sign * (.565 - .359 * close) - p.x) * weight;
    p.y += (.57 + .103 * close - p.y) * weight;
    p.z += (.63 + .236 * close + .058 * Math.sin(Math.PI * close) - p.z) * weight;
  };
}

// Build a smooth radially-subdivided elliptical patch lying directly on the outer ellipsoid surface
// around direction (dx, dy, dz) in glTF space (x, y=up, z=front). Zero CSG artifacts or clipping!
function buildConformalEyeDisc(dirX, dirY, dirZ, rx, ry, kScale, mat, segs = 32, rings = 6) {
  const len = Math.hypot(dirX, dirY, dirZ);
  const ux = dirX / len, uy = dirY / len, uz = dirZ / len;
  // Local tangent basis on unit sphere around u
  const n = new THREE.Vector3(ux, uy, uz);
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(up, n).normalize();
  const localUp = new THREE.Vector3().crossVectors(n, right).normalize();

  const pos = [], idx = [], coords = [];
  const evalPt = (t, r) => {
    coords.push(r * Math.cos(t), r * Math.sin(t));
    const a = r * rx * Math.cos(t);
    const b = r * ry * Math.sin(t);
    const p = n.clone().addScaledVector(right, a).addScaledVector(localUp, b).normalize();
    return [BX * kScale * p.x, BZ + BZ * kScale * p.y, BY * kScale * p.z];
  };
  pos.push(...evalPt(0, 0));
  for (let ri = 1; ri <= rings; ri++) {
    const r = ri / rings;
    for (let si = 0; si < segs; si++) pos.push(...evalPt((Math.PI * 2 * si) / segs, r));
  }
  for (let si = 0; si < segs; si++) idx.push(0, 1 + si, 1 + ((si + 1) % segs));
  for (let ri = 1; ri < rings; ri++) {
    const a0 = 1 + (ri - 1) * segs, b0 = 1 + ri * segs;
    for (let si = 0; si < segs; si++) {
      const sn = (si + 1) % segs;
      idx.push(a0 + si, b0 + si, b0 + sn, a0 + si, b0 + sn, a0 + sn);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(coords, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, mat);
}

// Draw iris and catchlights in the same curved patch as the pupil.
// The upper lid cuts all three together, including during a slow blink.
function eyeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { blink: { value: 0 }, lid: { value: 0 }, ink: { value: v3(EYE.black) }, iris: { value: v3(EYE.iris) } },
    vertexShader: `varying vec2 p;
      uniform float blink;
      void main(){
        p=uv;
        vec3 center=vec3(0.,.96,0.);
        vec3 radii=vec3(1.06,.96,1.);
        vec3 dir=(position-center)/radii;
        // The eye patch sits on a sloped surface. Flatten along its tangent,
        // then restore the shell radius so it never sinks into the head.
        vec3 up=normalize(vec3(0.,1.,0.)-normalize(dir)*normalize(dir).y);
        dir -= up*(.125*p.y*.92*blink);
        vec3 eye=center+radii*normalize(dir)*1.008;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(eye,1.);
      }`,
    fragmentShader: `varying vec2 p;
      uniform vec3 ink, iris;
      uniform float lid, blink;
      float spot(vec2 q,float r){
        float d=length(q);
        float aa=max(0.01,fwidth(d)*0.48);
        return 1.-smoothstep(r-aa,r+aa,d);
      }
      void main(){
        float line=1.05-1.27*lid+0.07*lid*p.x*p.x;
        if(p.y>line) discard;
        vec3 c=mix(ink,iris,spot((p-vec2(0.,-.49))*vec2(1.,1.65),.61));
        float glint=spot(p-vec2(.19,.39-.88*lid),.35-.075*lid);
        float dot2=spot(p-vec2(-.41,-.28),.117)*(1.-lid);
        c=mix(c,vec3(1.),max(glint,dot2));
        gl_FragColor=vec4(mix(c,ink,max(smoothstep(.5,.9,blink),smoothstep(line-.19,line-.08,p.y)*lid)),1.);
      }`,
  });
}

function parse(buf) {
  return new Promise((res, rej) => new GLTFLoader().parse(buf, '', res, rej));
}

export async function buildSpheal(arrayBuffer) {
  const gltf = await parse(arrayBuffer);
  const G = {};
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    G[o.name] = g;
  });

  // Transform hierarchy:
  //   root -> squash -> orient (yaw/roll/pitch) -> spin (forward roll / belly-up) -> holder
  const root = new THREE.Group();
  const squash = new THREE.Group();
  const orient = new THREE.Group(); orient.position.copy(BODY_CENTER); orient.rotation.order = 'YXZ';
  const spin = new THREE.Group();
  const holder = new THREE.Group(); holder.position.copy(BODY_CENTER).negate();
  root.add(squash); squash.add(orient); orient.add(spin); spin.add(holder);

  const pickables = []; // { mesh, tag }
  const rig = {
    root, squash, orient, spin, holder, pickables,
    eyes: {}, ears: {}, flippers: {}, flipperBase: {}, flipperMeshes: [], clapPose: {}, arcs: {}, sleepLines: {},
  };

  function makeMesh(geo, mat, parent, tag, outline) {
    const m = new THREE.Mesh(geo, mat);
    parent.add(m);
    if (outline) {
      addOutlineNormals(geo);
      const o = new THREE.Mesh(geo, outlineMat(outline.color, outline.width ?? OUTLINE_W));
      o.renderOrder = -1; m.add(o);
    }
    if (tag) pickables.push({ mesh: m, tag });
    return m;
  }
  function pivotGroup(parent, pv) {
    const g = new THREE.Group(); g.position.copy(pv);
    const inner = new THREE.Group(); inner.position.copy(pv).negate();
    g.add(inner); parent.add(g); return { pivot: g, inner };
  }
  const blueMat = () => toon(PAL.blue.base, PAL.blue.shadow);
  const creamMat = () => toon(PAL.cream.base, PAL.cream.shadow, PAL.cream.rim);
  const blueOL = { color: PAL.blue.outline }, creamOL = { color: PAL.cream.outline };

  // --- static body ---
  makeMesh(G.blue, blueMat(), holder, 'body', blueOL);
  makeMesh(G.cream, creamMat(), holder, 'body', creamOL);
  makeMesh(G.spots, toon(PAL.spot.base, PAL.spot.shadow, [0.8, 0.92, 1], 0, true), holder, 'body');
  // Shorten the tips slightly and roll the entire front of each tooth
  // forward along the face. Leave the root embedded in the blue muzzle.
  const teeth = G.tusks.attributes.position;
  for (let i = 0; i < teeth.count; i++) {
    const x = teeth.getX(i), y = teeth.getY(i), z = teeth.getZ(i);
    const tip = THREE.MathUtils.clamp((1.21 - y) / .165, 0, 1);
    teeth.setXYZ(i, x + Math.sign(x)*.016, y + .014*tip, z + .018 + .015*tip);
  }
  G.tusks.computeVertexNormals();
  makeMesh(G.tusks, toon(PAL.tusk.base, PAL.tusk.shadow), holder, 'body', { color: PAL.tusk.outline, width: 0.008 });
  makeMesh(G.nostrils, flat(EYE.nostril), holder, null);

  rig.setMouth = makeSmile(holder);

  // --- tail (official centered 3-lobe seal tail; pivot at glTF coords of sculta (0.0, 0.44, 0.22)) ---
  const tailP = pivotGroup(holder, new THREE.Vector3(0.0, 0.22, -0.44));
  makeMesh(G.tail, blueMat(), tailP.inner, 'tail', blueOL);
  rig.tail = tailP.pivot;

  // --- flippers (rooted at lower-front belly matching official SwSh/Sleep rest stance) ---
  const fl = splitBySide(G.flippers);
  for (const s of ['L', 'R']) {
    const sign = s === 'R' ? 1 : -1;
    const base = new THREE.Vector3(sign * 0.54, 0.30, 0.32);
    const P = pivotGroup(holder, base);
    P.pivot.rotation.order = 'YZX'; // raise (Z) first, then swing forward/inward (Y) for clapping!
    rig.flipperMeshes.push(makeMesh(fl[s], creamMat(), P.inner, 'flipper', creamOL));
    rig.flippers[s] = P.pivot;
    rig.flipperBase[s] = base.clone();
    rig.clapPose[s] = clapRig(P.pivot, sign);
  }

  // --- ears (+ inner pads) ---
  const ears = splitBySide(G.ears), earsIn = splitBySide(G.ears_inner);
  for (const s of ['L', 'R']) {
    const c = bboxCenter(ears[s]);
    const pv = c.clone().lerp(BODY_CENTER, 0.4);
    const P = pivotGroup(holder, pv);
    makeMesh(ears[s], blueMat(), P.inner, 'ear', blueOL);
    makeMesh(earsIn[s], toon(PAL.earIn.base, PAL.earIn.shadow, [0.8, 0.95, 1], 0, true), P.inner, null);
    P.pivot.position.y += .037;
    P.pivot.position.z += .028;
    rig.ears[s] = P.pivot;
  }

  // --- eyes: clean conformal procedural eye layers (zero CSG clipping / zero noise rings at any angle!) ---
  for (const s of ['L', 'R']) {
    const sign = s === 'R' ? 1 : -1;
    const ex = sign * 0.375, ey = 0.621, ez = 0.745;
    const elen = Math.hypot(ex, ey, ez);
    const c = new THREE.Vector3(BX * ex / elen, BZ + BZ * ey / elen, BY * ez / elen);
    const P = pivotGroup(holder, c);

    const eye = eyeMaterial();
    const mEye = buildConformalEyeDisc(ex, ey, ez, .115, .125, 1.008, eye);
    mEye.renderOrder = 2; P.inner.add(mEye); pickables.push({ mesh: mEye, tag: 'eye' });
    rig.eyes[s] = { pivot: P.pivot, center: c, lid: eye.uniforms.lid, blink: eye.uniforms.blink };

    const n = new THREE.Vector3(c.x / (BX * BX), (c.y - BZ) / (BZ * BZ), c.z / (BY * BY)).normalize();
    const arcMat = flat(EYE.black, -8);

    // curved arc: ^ ^ when happy, gentle ︶ ︶ when sitting & dozing
    const holderArc = new THREE.Group();
    holderArc.position.copy(c).addScaledVector(n, 0.024);
    holderArc.up.set(0, 1, 0); holderArc.lookAt(holderArc.position.clone().add(n));
    const arc = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.023, 8, 28, Math.PI), arcMat);
    arc.scale.y = 0.85; arc.position.y = -0.045;
    const capG = new THREE.SphereGeometry(0.023, 10, 8);
    for (const sx of [-1, 1]) { const cap = new THREE.Mesh(capG, arcMat); cap.position.set(sx * 0.105, 0, 0); arc.add(cap); }
    holderArc.add(arc); holderArc.visible = false;
    holder.add(holderArc);
    rig.arcs[s] = { group: holderArc, arc };

    // peaceful sleep line (— —) for belly-up / side-lying sleep: gently drooping outer corner (never frowning!)
    const holderLine = new THREE.Group();
    holderLine.position.copy(c).addScaledVector(n, 0.024);
    holderLine.up.set(0, 1, 0); holderLine.lookAt(holderLine.position.clone().add(n));
    const bar = new THREE.Mesh(new THREE.CapsuleGeometry(0.020, 0.145, 6, 12), arcMat);
    bar.rotation.z = Math.PI / 2 + (s === 'R' ? 0.05 : -0.05);
    bar.position.y = -0.01;
    holderLine.add(bar); holderLine.visible = false;
    holder.add(holderLine);
    rig.sleepLines[s] = holderLine;
  }

  // --- apple (separate so it can wobble / be juggled / drop & roll away) ---
  const appleP = pivotGroup(holder, new THREE.Vector3(0, 1.86, 0.02));
  makeMesh(G.apple, toon(PAL.apple.base, PAL.apple.shadow, PAL.apple.rim, PAL.apple.spec), appleP.inner, 'apple', { color: PAL.apple.outline, width: 0.011 });
  makeMesh(G.stem, toon(PAL.stem.base, PAL.stem.shadow), appleP.inner, 'apple');
  appleP.pivot.visible = false; // not permanent — spawned probabilistically
  rig.apple = appleP.pivot;

  return rig;
}

export async function buildIceFloe(arrayBuffer) {
  const gltf = await parse(arrayBuffer);
  const group = new THREE.Group();
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry.clone(); g.applyMatrix4(o.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    const isSnow = o.name.includes('snow');
    const pal = isSnow ? PAL.snow : PAL.ice;
    const mat = toon(pal.base, pal.shadow, pal.rim, pal.spec || 0);
    const m = new THREE.Mesh(g, mat);
    addOutlineNormals(g);
    const ol = new THREE.Mesh(g, outlineMat(pal.outline, isSnow ? 0.011 : 0.015));
    ol.renderOrder = -1;
    m.add(ol);
    group.add(m);
  });
  group.visible = false;
  return group;
}
