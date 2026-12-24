// Spheal desktop pet — behaviour, physics, classic actions (clap, roll, sleep, probabilistic apple).
import * as THREE from 'three';
import { buildSpheal, buildIceFloe } from './rig.js';
import { sfx, setSound, loadCries } from './audio.js';

const SNAP = new URLSearchParams(location.search).has('snapshot');
const DEBUG = new URLSearchParams(location.search).has('debug');
const CANVAS_PX = { s: 208, m: 280, l: 384 }; // ~80% of previous size
const VIEW_UNITS = 4.6;                       // scene units visible vertically in the canvas
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const ease = (u) => (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);
const wrapPi = (a) => { a = (a + Math.PI) % (Math.PI * 2); return a < 0 ? a + Math.PI : a - Math.PI; };

class Spring {
  constructor(k = 140, c = 13, x = 0) { this.k = k; this.c = c; this.x = x; this.v = 0; this.t = x; }
  step(dt) {
    const n = Math.max(1, Math.ceil(dt / 0.006)), h = dt / n;
    for (let i = 0; i < n; i++) { this.v += (-this.k * (this.x - this.t) - this.c * this.v) * h; this.x += this.v * h; }
    return this.x;
  }
}

// ---------------------------------------------------------------- three.js setup
const cv = document.getElementById('cv');
const stage = document.getElementById('stage');
const hitpadEl = document.getElementById('hitpad');
const shadowEl = document.getElementById('shadow');
const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: SNAP });
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
if (SNAP) renderer.setClearColor(0xdfe9f4, 1); else renderer.setClearColor(0x000000, 0);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(24, 1, 1, 60);
{
  const target = new THREE.Vector3(0, 1.6, 0), d = VIEW_UNITS / (2 * Math.tan(THREE.MathUtils.degToRad(12)));
  const el = THREE.MathUtils.degToRad(11);
  camera.position.set(0, target.y + d * Math.sin(el), d * Math.cos(el));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
}
let C = SNAP ? 600 : CANVAS_PX.m, groundPx = 0, ppu = 1;
function setCanvasSize(px) {
  C = px; renderer.setPixelRatio(window.devicePixelRatio || 1); renderer.setSize(C, C, false);
  cv.style.width = cv.style.height = C + 'px';
  const g = new THREE.Vector3(0, 0, 0).project(camera);
  groundPx = (1 - g.y) / 2 * C; ppu = C / VIEW_UNITS;
}

// ---------------------------------------------------------------- state
const S = {
  W: window.innerWidth, H: window.innerHeight,
  x: 400, y: 0, vx: 0, vy: 0, mode: 'air',   // air | idle | roll | drag | sleep
  t: 0, idleTime: 0, nextAct: 3, hops: 0, hopWait: 0, hopTarget: undefined, crouch: 0, pendingHop: null,
  roll: null,                                // { dir, target, phase, t, angle, speed, stepMark }
  sleepPose: 'belly',                        // belly (Pokémon Sleep) | side (lying mouth-open) | sit
  sleepLift: 0, sleepSide: 1, sleepClap: 0, sleepClapT0: 0, nextSleepClap: 4, _sleepClapped: false,
  apple: null,                               // null | { state: 'drop'|'stay'|'fall', ... }
  cur: { x: -9999, y: -9999 }, hit: null, interactive: false, down: null, grab: { x: 0, y: 0 },
  petE: 0, petFx: 0, blinkT: rand(2, 5), blink: 0, gaze: null,
  clap: 0, clapT0: 0, clapCount: 0, doze: null,
  flap: 0, wag: 0, happy: 0, mouth: 0, wide: 0, flip: null, applePop: null, zT: 0, snowT: 0,
  prev: { x: 0, y: 0, vx: 0, vy: 0 },
  set: { scale: 'm', wander: true, look: true, appleChance: true, sound: true, sleepAfter: 120 },
};
let rig = null;
let iceFloe = null;

// pose springs
const sp = {
  sq: new Spring(190, 13), round: new Spring(85, 12),
  yaw: new Spring(85, 11), pitch: new Spring(85, 11), roll: new Spring(80, 10),
  spin: new Spring(75, 10), ice: new Spring(90, 11),
  fR: new Spring(170, 12), fL: new Spring(170, 12), finR: new Spring(220, 14), finL: new Spring(220, 14), clapSlide: new Spring(220, 15),
  tail: new Spring(120, 8), earR: new Spring(150, 9), earL: new Spring(150, 9),
  mouth: new Spring(180, 14),
  aRZ: new Spring(70, 5), aRX: new Spring(70, 5), aY: new Spring(120, 7),
};
// final pose (what applyPose consumes)
const P = {
  sq: 0, round: 0, bounceY: 0, iceAmt: 0, iceBob: 0, yaw: 0, pitch: 0, roll: 0, spin: 0,
  fR: 0, fL: 0, fin: 0, finR: undefined, finL: undefined, clapSlide: 0, tail: 0, earR: 0, earL: 0, mouth: 0,
  aRZ: 0, aRX: 0, aY: 0,
  eyes: 'open', blink: 0, wide: 0, lid: 0, clapWeight: 0, close: 0,
  appleVisible: false, appleScale: 1, appleFree: null,
};

// The camera looks down, so a flipper in front of the body projects below
// the floor even when all its vertices are above y=0. Measure the signed
// height above the plane through the camera and the work-area baseline.
const floorSlope = camera.position.y / camera.position.z;
function flipperClearance() {
  let lift = 0;
  for (const mesh of rig.flipperMeshes) {
    mesh.updateWorldMatrix(true, false);
    const m = mesh.matrixWorld.elements;
    const a = m[1]-floorSlope*m[2], b = m[5]-floorSlope*m[6];
    const c = m[9]-floorSlope*m[10], h = m[13]-floorSlope*m[14];
    const xyz = mesh.geometry.attributes.position.array;
    for (let i=0; i<xyz.length; i+=3) {
      lift = Math.max(lift, .017 - (a*xyz[i] + b*xyz[i+1] + c*xyz[i+2] + h));
    }
  }
  return lift;
}

function applyPose() {
  const s = P.sq;
  const rd = clamp(P.round, 0, 1);
  rig.squash.position.y = P.bounceY;
  // World-space squash/stretch: gentle horizontal gravity settle is always aligned to the floor (never diagonal!)
  rig.squash.scale.set(1 - 0.50 * s, 1 + s, 1 - 0.50 * s);
  rig.orient.rotation.set(P.pitch, P.yaw, P.roll);
  rig.spin.rotation.x = P.spin;
  // Normalize static mesh eccentricity (BX=1.06, BZ=0.96, BY=1.00) -> exact 1.00:1.00:1.00 sphere BEFORE tilting!
  rig.spin.scale.set(
    1 + (1.00 / 1.06 - 1) * rd,
    1 + (1.00 / 0.96 - 1) * rd,
    1
  );

  // flippers: resting downward-splayed at cs=0; raise higher (+Y/+Z) & swing inward (-Y) when clapping!
  const cs = clamp(P.clapSlide, 0, 1);
  for (const side of ['L', 'R']) {
    const sign = side === 'R' ? 1 : -1;
    const b = rig.flipperBase[side];
    const f = rig.flippers[side];
    f.position.set(b.x - sign * 0.28 * cs, b.y + 0.36 * cs, b.z + 0.44 * cs);
    const raise = side === 'R' ? P.fR : P.fL;
    const fin = side === 'R' ? (P.finR ?? P.fin) : (P.finL ?? P.fin);
    f.rotation.set(0, -sign * fin, sign * raise);
    rig.clapPose[side](P.clapWeight, P.close);
  }
  if (S.mode === 'idle') {
    // Reserve space for the lower outline; keep the timed bounce independent.
    rig.squash.position.y = 0;
    const support = Math.max(.105, flipperClearance());
    P.bounceY = Math.max(S.sleepLift, support + P.clapWeight * (.016 + .039 * (1 - P.close)));
    rig.squash.position.y = P.bounceY;
  }
  rig.tail.rotation.y = P.tail;
  rig.ears.R.rotation.z = -P.earR; rig.ears.L.rotation.z = P.earL;

  rig.setMouth(P.mouth);

  // eyes: open | happy (^ ^) | sleepArc (cute gentle ︶ ︶) | sleepLine (peaceful — —)
  for (const side of ['L', 'R']) {
    const e = rig.eyes[side], a = rig.arcs[side], l = rig.sleepLines[side];
    e.lid.value = P.lid; e.blink.value = P.blink;
    e.pivot.visible = P.eyes === 'open';
    if (e.pivot.visible) {
      e.pivot.scale.setScalar(1 + P.wide * 0.10);
    }
    const useArc = ['happy', 'sleepArc', 'yawn'].includes(P.eyes);
    a.group.visible = useArc;
    if (useArc) {
      const dozing = P.eyes === 'sleepArc';
      a.arc.rotation.z = dozing ? Math.PI : 0;
      a.arc.scale.y = dozing ? 0.74 : P.eyes === 'yawn' ? 0.35 : 0.85;
      a.arc.position.y = dozing ? 0.032 : -0.045;
    }
    l.visible = P.eyes === 'sleepLine';
  }

  // apple
  const A = rig.apple;
  A.visible = P.appleVisible;
  A.scale.setScalar(Math.max(0.001, P.appleScale));
  if (A.visible) {
    if (P.appleFree) {
      const f = P.appleFree;
      rig.root.updateMatrixWorld(true);
      const dsq = new THREE.Vector3(f.x || 0, 1.86 + (f.h || 0), 0.02 + (f.z || 0));
      const wp = rig.squash.localToWorld(dsq.clone());
      A.position.copy(rig.holder.worldToLocal(wp));
      const qh = new THREE.Quaternion(); rig.holder.getWorldQuaternion(qh);
      const qd = new THREE.Quaternion().setFromEuler(new THREE.Euler(f.spinX || 0, f.spinY || 0, f.spinZ || 0));
      A.quaternion.copy(qh.invert().multiply(qd));
    } else {
      A.position.set(0, 1.86 + P.aY, 0.02);
      A.rotation.set(P.aRX, 0, P.aRZ);
    }
  }

  // sleeping 3D ice floe with light snow patches
  if (iceFloe) {
    const ia = clamp(P.iceAmt, 0, 1.15);
    iceFloe.visible = ia > 0.02;
    if (iceFloe.visible) {
      const sXZ = clamp(ia, 0.01, 1.06);
      const sY = clamp(ia * 1.1, 0.01, 1.04);
      iceFloe.scale.set(sXZ, sY, sXZ);
      iceFloe.position.set(0, P.iceBob, -0.02);
    }
  }
}

// ---------------------------------------------------------------- particles
function fx(text, cls, x, y, extra = {}) {
  const el = document.createElement('div');
  el.className = 'fx ' + cls;
  if (extra.dot) {
    const d = Math.max(2, Math.round(extra.dot * k()));
    el.style.width = el.style.height = d + 'px';
    if (extra.op !== undefined) el.style.setProperty('--op', extra.op);
  } else {
    el.textContent = text;
    el.style.fontSize = Math.round((extra.size || 19) * k()) + 'px';
  }
  el.style.left = x + 'px'; el.style.top = y + 'px';
  if (extra.dx !== undefined) el.style.setProperty('--dx', extra.dx + 'px');
  if (extra.sway !== undefined) el.style.setProperty('--sway', extra.sway + 'px');
  if (extra.dur !== undefined) el.style.setProperty('--dur', extra.dur + 's');
  stage.appendChild(el); el.addEventListener('animationend', () => el.remove());
}
const headPos = () => ({ x: S.x, y: S.y - 1.9 * ppu });

// ---------------------------------------------------------------- apple lifecycle (probabilistic!)
const hasSteadyApple = () => S.apple && S.apple.state === 'stay';

function spawnApple(force = false) {
  if (!force && !S.set.appleChance) return;
  if (S.apple || S.mode !== 'idle') return;
  S.apple = { state: 'drop', t: 0, dur: 0.46 };
  S.wide = 0.5;
}
function dropApple(impulseX = 0) {
  if (!S.apple || S.apple.state === 'fall') return;
  const vx = impulseX ? clamp(impulseX, -2.5, 2.5) : (Math.random() < 0.5 ? -1.35 : 1.35);
  S.apple = { state: 'fall', t: 0, dur: 0.68, x: 0, h: 0.05, vx, vy: 1.55, spinX: 0, spinY: 0, spinZ: 0 };
  S.applePop = null;
}
function toggleAppleManual() {
  wake();
  if (S.apple && S.apple.state !== 'fall') { dropApple(); sfx.pop(); }
  else {
    if (S.mode === 'roll') stopRoll();
    if (S.mode === 'idle') spawnApple(true);
  }
}

// ---------------------------------------------------------------- actions
const floorY = () => S.H - 1;
const k = () => C / 280;                       // size scale for physics (80% scale)
const G = () => 3300 * k();
const onFloor = () => S.mode === 'idle' || S.mode === 'sleep' || S.mode === 'roll';
function activity() { S.idleTime = 0; }

function wake() {
  S.doze = null;
  if (S.mode !== 'sleep') return;
  S.mode = 'idle'; S.wide = 0.85; sp.sq.v += 3.2; sfx.wake(); S.nextAct = 2.5;
}
function stopRoll() {
  if (S.mode !== 'roll') return;
  sp.spin.x = wrapPi(S.roll ? S.roll.angle : sp.spin.x);
  sp.spin.t = 0; sp.spin.v = 0;
  S.roll = null; S.vx = 0; S.mode = 'idle';
}
function startHop(dir, power = 1) {
  S.crouch = 0.12; S.pendingHop = { dir, power };
}
function launchHop({ dir, power }) {
  const margin = 1.2 * ppu;
  if ((S.x < margin + 60 && dir < 0) || (S.x > S.W - margin - 60 && dir > 0)) dir = -dir;
  S.vy = -950 * k() * power; S.vx = dir * rand(250, 340) * k() * power; S.mode = 'air'; sp.sq.v += 5; sfx.hop();
}

// The reference has four distinct contacts, about 1/3 s apart.
// Key the palms, jaw and head to the same clock, independent of frame rate.
const ramp = (t, a, b) => THREE.MathUtils.smoothstep(t, a, b);
const pulse = (t,a,b,c,d) => ramp(t,a,b) * (1-ramp(t,c,d));
const BEAT = .34, CLAPS = 4, FIRST_HIT = .36;
const LAST_HIT = FIRST_HIT + (CLAPS - 1) * BEAT;
const CLAP_END = LAST_HIT + .37;
function startClap() {
  wake();
  if (S.mode === 'roll') stopRoll();
  if (S.mode !== 'idle') return;
  S.crouch = S.hops = 0; S.pendingHop = null; S.gaze = null;
  S.clap = CLAP_END; S.clapT0 = S.t; S.clapCount = 0;
  S.happy = S.mouth = 0;
  S.nextAct = Math.max(S.nextAct, 3.0);
}

const DOZE_LENGTH = 9.65;
function startDoze() {
  if (S.mode === 'roll') stopRoll();
  if (S.mode === 'sleep') S.mode = 'idle';
  if (S.mode !== 'idle') return;
  S.clap = S.happy = S.mouth = S.wide = S.hops = S.crouch = 0;
  S.pendingHop = S.gaze = null;
  S.doze = 0; S.petE = 0;
  S.nextAct = rand(3, 6);
}
function dozePose(t) {
  const weight = pulse(t, 0,.48,9.16,DOZE_LENGTH);
  const yawn = pulse(t,1.35,2.85,4.12,5.12);
  const nod = pulse(t,4.84,5.62,6.13,6.93) + pulse(t,8.08,8.78,9.04,9.53);
  const closed = pulse(t,1.73,2.02,4.32,4.58);
  return { weight, yawn, nod, closed };
}

// Classic Roll! (图3)
function startRoll(targetX, initialSpeed = 0) {
  wake();
  if (S.mode !== 'idle' && S.mode !== 'roll') return;
  if (S.apple && S.apple.state !== 'fall') dropApple((targetX > S.x ? -1.4 : 1.4));
  S.clap = 0; S.hops = 0; S.crouch = 0; S.pendingHop = null;
  const margin = 1.35 * ppu;
  let tx = targetX;
  if (tx === undefined) {
    // Pick a spot reasonably far away so the roll feels satisfying
    const candidates = [rand(margin, S.W - margin), rand(margin, S.W - margin)];
    tx = Math.abs(candidates[0] - S.x) > Math.abs(candidates[1] - S.x) ? candidates[0] : candidates[1];
    if (Math.abs(tx - S.x) < 2.2 * ppu) tx = S.x > S.W * 0.5 ? margin + rand(0, 120) : S.W - margin - rand(0, 120);
  }
  tx = clamp(tx, margin, S.W - margin);
  const dir = tx >= S.x ? 1 : -1;
  S.mode = 'roll';
  S.roll = {
    dir, target: tx,
    phase: initialSpeed > 40 ? 'rolling' : 'turn',
    t: 0, angle: wrapPi(sp.spin.x),
    speed: Math.max(initialSpeed, 0),
    maxSpeed: rand(290, 380) * k(),
    stepMark: 0,
  };
  S.vx = dir * S.roll.speed;
  if (initialSpeed <= 40) sfx.squeak();
}

function startFlip() {
  if (S.mode === 'roll') stopRoll();
  S.clap = 0;
  if (!onFloor() || S.flip) return;
  wake();
  S.crouch = 0.14; S.pendingHop = { flip: true };
}
function launchFlip() {
  const v0 = 1250 * k();
  S.vy = -v0; S.vx = 0; S.mode = 'air'; sp.sq.v += 6;
  const air = (2 * v0) / G();
  S.flip = { t: 0, dur: air }; sfx.hop();
}
function popApple() {
  if (!hasSteadyApple() || S.applePop) return;
  S.applePop = { t: 0, dur: 0.78, h: 1.3, spins: 1 };
  S.apple.left = Math.min(35, S.apple.left + 8);
  sfx.pop();
}
function poke(tag) {
  activity(); S.petFx = 0;
  if (S.mode === 'sleep' || S.doze !== null) { wake(); return; }
  if (S.mode === 'roll') { stopRoll(); sp.sq.v -= 4; S.happy = 1.1; sfx.squeak(); return; }
  if (tag === 'apple') { popApple(); return; }
  if (tag === 'flipper') { startClap(); return; }
  if (tag === 'tail') { S.wag = 1.8; S.happy = 1.1; sfx.squeak(); return; }
  sp.sq.v -= 5; S.happy = 1.4; sfx.squeak();
  const h = headPos(); for (let i = 0; i < 2; i++) fx('❤', 'heart', h.x + rand(-24, 24), h.y + rand(-8, 16), { dx: rand(-18, 18), size: rand(16, 24) });
  if (S.mode === 'idle') {
    const r = Math.random();
    if (r < 0.25) startClap();
    else if (r < 0.45) startHop(Math.random() < 0.5 ? -1 : 1, 0.45);
    else if (r < 0.58 && !S.apple && S.set.appleChance) spawnApple();
  }
}

// Classic Sleep! (图1 belly-up, 图2 side-lying mouth open, plus sit)
function startSleep(pose = null) {
  S.doze = null;
  if (S.mode === 'roll') stopRoll();
  if (S.mode !== 'idle' && S.mode !== 'sleep') return;
  if (!pose) {
    const r = Math.random();
    pose = r < 0.45 ? 'belly' : (r < 0.88 ? 'side' : 'sit');
  }
  S.sleepPose = pose;
  S.sleepSide = Math.random() < 0.5 ? -1 : 1;
  if (pose !== 'sit' && S.apple && S.apple.state !== 'fall') dropApple(S.sleepSide * 1.4);
  S.mode = 'sleep'; S.zT = 0.6; S.snowT = 0.25; S.clap = 0; S.happy = 0; S.mouth = 0;
  S.sleepClap = 0; S.nextSleepClap = rand(3.0, 6.5); S._sleepClapped = false;
  sfx.yawn(); sp.sq.v += 2;
}
function toggleSleep() {
  if (S.mode === 'sleep') { wake(); return; }
  if (onFloor()) startSleep();
}

function chooseAction() {
  S.nextAct = rand(2.6, 6.8);
  if (!S.set.wander) return;
  const r = Math.random();
  if (r < 0.34) {
    // Classic roll across the taskbar!
    startRoll();
  } else if (r < 0.54) {
    // Classic clap!
    startClap();
  } else if (r < 0.68 && !S.apple && S.set.appleChance) {
    // Probabilistic apple drop!
    spawnApple();
  } else if (r < 0.78) {
    // Short playful hops
    S.hops = Math.floor(rand(1, 3));
    S.hopTarget = rand(1.5 * ppu, S.W - 1.5 * ppu); S.hopWait = 0;
  } else if (r < 0.87) {
    S.gaze = { yaw: rand(-0.8, 0.8), pitch: rand(-0.1, 0.1), t: rand(1.2, 2.5) };
  } else if (r < 0.93) {
    startFlip();
  } else if (r < 0.975) {
    startDoze();
  } else {
    // Spontaneous short nap (sleepy baby seal!)
    startSleep();
    S.nextAct = rand(10, 18);
  }
}

// ---------------------------------------------------------------- update
function update(dt) {
  S.t += dt; S.idleTime += dt;
  const ground = floorY();
  const margin = 1.15 * ppu;

  // A seated yawn can also lead directly into the normal inactivity nap.
  if (S.doze !== null) {
    S.doze += dt;
    if (S.doze >= DOZE_LENGTH || S.mode !== 'idle') S.doze = null;
  }
  if (S.mode === 'idle' && S.set.sleepAfter > 0 && !S.flip && !S.clap && !S.pendingHop) {
    const left = S.set.sleepAfter - S.idleTime;
    if (left <= 0) startSleep();
    else if (left < DOZE_LENGTH && S.set.sleepAfter > DOZE_LENGTH && S.doze === null) startDoze();
  }

  // --- crouch -> launch
  if (S.crouch > 0) {
    S.crouch -= dt;
    if (S.crouch <= 0 && S.pendingHop) { const p = S.pendingHop; S.pendingHop = null; p.flip ? launchFlip() : launchHop(p); }
  }

  // --- movement
  S.prev.x = S.x; S.prev.y = S.y;
  if (S.mode === 'drag') {
    const tx = S.cur.x + S.grab.x, ty = S.cur.y + S.grab.y;
    const a = 1 - Math.exp(-dt * 42);
    S.x += (tx - S.x) * a; S.y += (ty - S.y) * a;
    S.x = clamp(S.x, margin * 0.5, S.W - margin * 0.5); S.y = clamp(S.y, 1.8 * ppu, ground);
    const nvx = (S.x - S.prev.x) / dt, nvy = (S.y - S.prev.y) / dt;
    S.vx += (nvx - S.vx) * Math.min(1, dt * 16); S.vy += (nvy - S.vy) * Math.min(1, dt * 16);
  } else if (S.mode === 'air') {
    S.vy += G() * dt; S.x += S.vx * dt; S.y += S.vy * dt;
    if (S.x < margin) { S.x = margin; S.vx = Math.abs(S.vx) * 0.6; }
    if (S.x > S.W - margin) { S.x = S.W - margin; S.vx = -Math.abs(S.vx) * 0.6; }
    if (S.y < 2.3 * ppu) { S.y = 2.3 * ppu; S.vy = Math.abs(S.vy) * 0.3; }
    if (S.y >= ground && S.vy > 0) {
      S.y = ground;
      const impact = S.vy;
      sp.sq.v -= clamp(impact / (260 * k()), 0, 9); sfx.land();
      if (impact > 520 * k()) { S.vy = -impact * 0.38; S.vx *= 0.72; }
      else {
        const carryVx = S.vx;
        S.vy = 0; S.vx = 0; S.mode = 'idle'; S.flip = null;
        S.hopWait = 0.16;
        // If tossed sideways, transition smoothly into a short inertial roll!
        if (Math.abs(carryVx) > 150 * k() && S.hops <= 0) {
          const brakeDist = clamp(Math.abs(carryVx) * 0.55, 1.0 * ppu, 3.8 * ppu);
          startRoll(S.x + Math.sign(carryVx) * brakeDist, Math.min(Math.abs(carryVx) * 0.85, 420 * k()));
        }
      }
    }
  } else if (S.mode === 'roll' && S.roll) {
    const R = S.roll;
    R.t += dt;
    if (R.phase === 'turn') {
      if (R.t >= 0.22) { R.phase = 'rolling'; R.t = 0; }
    } else if (R.phase === 'rolling') {
      const dist = (R.target - S.x) * R.dir;
      const decelZone = 1.4 * ppu;
      const desired = dist < decelZone ? Math.max(55 * k(), R.maxSpeed * (dist / decelZone)) : R.maxSpeed;
      R.speed += (desired - R.speed) * Math.min(1, dt * 7);
      const dx = R.dir * R.speed * dt;
      S.x += dx; S.vx = R.dir * R.speed;
      R.angle += Math.abs(dx) / (0.96 * ppu); // exact rolling without slipping
      if (R.angle - R.stepMark > Math.PI) { R.stepMark = R.angle; sfx.rollStep(); }
      const hitEdge = (R.dir < 0 && S.x <= margin) || (R.dir > 0 && S.x >= S.W - margin);
      if (hitEdge) S.x = clamp(S.x, margin, S.W - margin);
      if (dist <= 10 || hitEdge) {
        R.phase = 'settle'; R.t = 0; S.vx = 0;
        sp.spin.x = wrapPi(R.angle);
        sp.spin.v = R.speed / (1.8 * ppu); // cute settle wobble
      }
    } else if (R.phase === 'settle') {
      if (R.t >= 0.42) {
        S.roll = null; S.mode = 'idle';
        S.nextAct = rand(2.2, 5.5);
        // Cute post-roll reward: occasional clap or probabilistic apple drop
        const post = Math.random();
        if (post < 0.20) startClap();
        else if (post < 0.34 && !S.apple && S.set.appleChance) spawnApple();
      }
    }
  }

  // hop chain + autonomous behaviour
  if (S.mode === 'idle' && S.doze === null && S.clap <= 0 && !S.down) {
    if (S.hops > 0 && S.crouch <= 0 && !S.pendingHop) {
      S.hopWait -= dt;
      if (S.hopWait <= 0) { S.hops--; startHop(S.hopTarget > S.x ? 1 : -1, 0.85); }
    } else if (S.hops <= 0) {
      S.nextAct -= dt;
      if (S.nextAct <= 0 && !S.flip && S.crouch <= 0 && !S.pendingHop) chooseAction();
    }
  }

  const ax = (S.x - S.prev.x) / dt, ay = (S.y - S.prev.y) / dt;
  const accX = (ax - S.prev.vx) / Math.max(dt, 1e-3), accY = (ay - S.prev.vy) / Math.max(dt, 1e-3);
  S.prev.vx = ax; S.prev.vy = ay;

  // Violent drag shake knocks off apple
  if (S.mode === 'drag' && hasSteadyApple() && Math.abs(accX) > 12000 * k()) {
    dropApple(-Math.sign(accX) * 1.8);
  }

  // --- timers / envelopes
  for (const key of ['clap', 'flap', 'wag', 'happy', 'mouth', 'wide']) if (S[key] > 0) S[key] = Math.max(0, S[key] - dt);
  S.petE = Math.max(0, S.petE - dt * 0.6);
  if (S.petE > 0.9 && (S.mode === 'sleep' || S.doze !== null)) { wake(); S.petE = 0; }
  if (S.petE > 0.45 && S.mode !== 'sleep' && S.mode !== 'roll') {
    S.happy = Math.max(S.happy, 0.5); S.wag = Math.max(S.wag, 0.5);
    S.petFx -= dt; if (S.petFx <= 0) { S.petFx = 0.7; const h = headPos(); fx('❤', 'heart', h.x + rand(-22, 22), h.y + rand(-6, 18), { dx: rand(-14, 14), size: rand(16, 22) }); }
  }
  S.blinkT -= dt; if (S.blinkT <= 0) { S.blink = 0.15; S.blinkT = rand(2.2, 5.5); if (Math.random() < 0.2) S.blinkT = 0.3; }
  if (S.blink > 0) S.blink = Math.max(0, S.blink - dt);
  if (S.gaze) { S.gaze.t -= dt; if (S.gaze.t <= 0) S.gaze = null; }

  // --- apple state machine
  P.appleVisible = false; P.appleScale = 1; P.appleFree = null;
  if (S.apple) {
    const A = S.apple;
    P.appleVisible = true;
    if (A.state === 'drop') {
      A.t += dt; const u = clamp(A.t / A.dur, 0, 1);
      // ease-in fall from above
      const h = 1.65 * (1 - u * u);
      P.appleFree = { h, spinY: (1 - u) * Math.PI * 1.5 };
      P.appleScale = clamp(u * 3.5, 0.2, 1);
      if (u >= 1) {
        S.apple = { state: 'stay', left: rand(18, 34) };
        sp.sq.v -= 2.8; sp.aY.x = -0.05; sp.aY.v = -0.8;
        S.happy = Math.max(S.happy, 1.0);
        sfx.plop();
        const hp = headPos();
        fx('✨', 'spark', hp.x + rand(-18, 18), hp.y - 12, { dx: rand(-14, 14), size: 18 });
      }
    } else if (A.state === 'stay') {
      A.left -= dt;
      if (A.left <= 0 && !S.flip && !S.applePop && S.mode === 'idle') {
        dropApple();
      }
    } else if (A.state === 'fall') {
      A.t += dt; const u = clamp(A.t / A.dur, 0, 1);
      A.vy -= 9.5 * dt;
      A.x += A.vx * dt; A.h += A.vy * dt;
      A.spinZ -= A.vx * 3.2 * dt; A.spinX += 2.2 * dt;
      P.appleFree = { x: A.x, h: A.h, spinX: A.spinX, spinZ: A.spinZ };
      P.appleScale = clamp(1 - Math.max(0, (u - 0.6) / 0.4), 0, 1);
      if (u >= 1) { S.apple = null; P.appleVisible = false; P.appleFree = null; }
    }
  }

  // --- flip / apple pop overrides
  let flipSpin = 0;
  if (S.flip) {
    S.flip.t += dt; const u = clamp(S.flip.t / S.flip.dur, 0, 1);
    flipSpin = ease(u) * Math.PI * 2;
    if (hasSteadyApple()) {
      P.appleFree = { h: 1.35 * Math.sin(Math.PI * u), spinX: u * Math.PI * 2, spinY: u * Math.PI * 4 };
    }
    S.flap = 0.1;
  } else if (S.applePop && hasSteadyApple()) {
    const a = S.applePop; a.t += dt; const u = clamp(a.t / a.dur, 0, 1);
    P.appleFree = { h: a.h * 4 * u * (1 - u), spinX: 0, spinY: u * Math.PI * 2 * a.spins };
    if (u >= 1) { S.applePop = null; P.appleFree = null; sp.aY.x = -0.06; sp.aY.v = -1; sfx.plop(); }
  }

  // --- pose targets
  const asleep = S.mode === 'sleep', dragging = S.mode === 'drag', air = S.mode === 'air', rolling = S.mode === 'roll';
  const tt = S.t;
  const breath = Math.sin(tt * (asleep ? 1.45 : 2.3)) * (asleep ? (S.sleepPose === 'side' ? 0.010 : 0.036) : 0.012);
  let sqT = (asleep && S.sleepPose === 'side') ? (-0.004 + breath) : breath;
  if (S.crouch > 0) sqT = -0.2;
  else if (dragging) sqT = 0.09 + clamp(-S.vy / 5000, -0.05, 0.1);
  else if (air) sqT = clamp(-S.vy / (4800 * k()), -0.12, 0.2);
  else if (rolling && S.roll && S.roll.phase === 'rolling') sqT = -0.03 + 0.02 * Math.sin(S.roll.angle * 2);

  const doze = dozePose(S.doze ?? 0);
  const elapsed = S.clap > 0 && S.mode === 'idle' ? tt - S.clapT0 : 0;
  const clap = pulse(elapsed, 0, .20, LAST_HIT + .17, CLAP_END);
  const beat = (elapsed - FIRST_HIT) / BEAT;
  const nearest = clamp(Math.round(beat), 0, CLAPS-1);
  const phase = beat - nearest;
  const close = pulse(phase, -.43, -.046, .08, .48);
  P.clapWeight = clap; P.close = close;
  let clapSlideT = 0;
  if (clap && beat >= S.clapCount && S.clapCount < CLAPS) {
    S.clapCount++;
    sfx.clap();
  }
  sqT += doze.weight * (0.052*doze.yawn - 0.054*doze.nod);
  sqT += clap * (0.016 - .056*close);

  // dreamy belly-up sleep clapping! (occasional cozy 2-3 claps while snoozing belly-up)
  let sleepClapPulse = 0;
  if (asleep && S.sleepPose === 'belly') {
    if (S.sleepClap > 0) {
      S.sleepClap = Math.max(0, S.sleepClap - dt);
      const frac = ((tt - S.sleepClapT0) * 2.1) % 1;
      if (frac < 0.45) sleepClapPulse = 0;
      else if (frac < 0.68) sleepClapPulse = ease((frac - 0.45) / 0.23);
      else if (frac < 0.80) sleepClapPulse = 1;
      else sleepClapPulse = 1 - ease((frac - 0.80) / 0.20);
      clapSlideT = 0.25 + 0.68 * sleepClapPulse;
      sqT += 0.03 * sleepClapPulse;
      if (frac >= 0.66 && frac < 0.84 && !S._sleepClapped) {
        S._sleepClapped = true;
        sfx.clap();
        sp.sq.v += 1.0;
      }
      if (frac < 0.45) S._sleepClapped = false;
    } else {
      S.nextSleepClap -= dt;
      if (S.nextSleepClap <= 0) {
        S.sleepClap = rand(1.15, 1.65); // 2-3 dreamy claps
        S.sleepClapT0 = tt; S._sleepClapped = false;
        S.nextSleepClap = rand(5.0, 10.5);
      }
    }
  } else {
    S.sleepClap = 0;
  }
  sp.sq.t = sqT;
  sp.round.t = ((asleep && S.sleepPose === 'side') || rolling) ? 1 : 0;
  sp.ice.t = asleep ? 1 : 0;
  const iceBob = asleep ? Math.sin(tt * 1.45) * 0.016 : 0;
  // Rest snugly on top of the 3D ice floe (top surface z=0.28); spherical side-sleep snuggles cleanly at +0.25
  const iceLift = Math.max(0, sp.ice.x) * (S.sleepPose === 'side' ? 0.25 : 0.27) + iceBob;
  // Keep the timed bounce out of the smoothing feedback to avoid accumulating it at high refresh rates.
  S.sleepLift += ((asleep ? iceLift : 0) - S.sleepLift) * (1 - Math.exp(-18 * dt));
  P.bounceY = S.sleepLift;
  P.iceBob = iceBob;

  // orient & spin targets
  const cx = S.x, cy = S.y - 1.2 * ppu;
  let yawT = 0, pitchT = 0, rollT = 0, spinT = 0;
  if (asleep) {
    if (S.sleepPose === 'belly') {
      // 图1: Pokémon Sleep belly-up! Roll 180° onto back, tilt slightly so eyes, ears & belly all show!
      yawT = 0.28 * S.sleepSide;
      pitchT = -0.18;
      rollT = Math.PI * S.sleepSide + Math.sin(tt * 1.45) * 0.03;
      spinT = 0;
    } else if (S.sleepPose === 'side') {
      // 图2 reference: truly spherical lying on its side (~73°), 3/4 angle so both ears, round back + spots + tail all show!
      yawT = -0.34 * S.sleepSide;
      pitchT = -0.08;
      rollT = 1.28 * S.sleepSide + Math.sin(tt * 1.45) * 0.02;
      spinT = -0.06;
    } else {
      // Cute cozy sitting doze: gentle head tilt + sleepy nodding bob
      yawT = 0.10 * S.sleepSide;
      pitchT = 0.16 + 0.07 * Math.sin(tt * 1.15);
      rollT = 0.16 * S.sleepSide + 0.03 * Math.sin(tt * 1.15);
    }
  } else if (rolling && S.roll) {
    const R = S.roll;
    if (R.phase === 'turn') {
      yawT = R.dir * 1.32;
      spinT = -0.24;
    } else if (R.phase === 'rolling') {
      yawT = R.dir * 1.32;
      spinT = R.angle;
      sp.spin.x = R.angle; sp.spin.v = 0;
    } else {
      yawT = 0;
      spinT = 0;
    }
  } else {
    if (S.set.look) {
      yawT = clamp((S.cur.x - cx) / (5 * ppu), -1, 1) * 0.72;
      pitchT = clamp((S.cur.y - cy) / (5 * ppu), -1, 1) * 0.26;
    }
    if (S.gaze) { yawT = S.gaze.yaw; pitchT = S.gaze.pitch; }
    if (clap || doze.weight) { yawT = 0; pitchT = 0; }
    if (air && !S.flip && Math.abs(S.vx) > 80) yawT = Math.sign(S.vx) * 0.65;
    if (dragging) { yawT = clamp(S.vx / 900, -0.7, 0.7); pitchT = -0.12; }
    rollT = dragging ? clamp(-S.vx / 1600, -0.5, 0.5) : (air ? clamp(-S.vx / 2200, -0.22, 0.22) : 0);
  }
  sp.yaw.t = yawT; sp.pitch.t = pitchT; sp.roll.t = rollT; sp.spin.t = spinT;

  // flippers (0 = official resting downward-splayed stance on ground; + = raise up!)
  const flapAmt = (S.flap > 0 || (S.happy > 0.6 && S.clap <= 0)) ? 1 : 0;
  let raiseR = 0.02 * Math.sin(tt * 1.7), raiseL = 0.02 * Math.sin(tt * 1.7 + 1);
  if (flapAmt) { const f = 0.55 + 0.25 * Math.sin(tt * 14); raiseR = f; raiseL = f; }
  if (air && !dragging) { raiseR = Math.max(raiseR, 0.55); raiseL = Math.max(raiseL, 0.55); }
  if (dragging) { const f = 0.45 + 0.35 * Math.sin(tt * 17); raiseR = f; raiseL = 0.45 + 0.35 * Math.sin(tt * 17 + 1.7); }
  if (rolling) { raiseR = raiseL = 0.32; }
  if (asleep) {
    if (S.sleepPose === 'belly') {
      if (S.sleepClap > 0) {
        raiseR = raiseL = 0.75 - 0.22 * sleepClapPulse;
      } else {
        // Upside down: resting flippers naturally point up toward belly; tiny cozy twitch
        const tw = Math.pow(Math.max(0, Math.sin(tt * 0.7)), 14) * 0.22;
        raiseR = 0.08 + tw; raiseL = 0.08 + Math.sin(tt * 1.45) * 0.04;
      }
    } else if (S.sleepPose === 'side') {
      // Upper flipper drapes cozily over the round cream belly; lower flipper lies flat horizontally along the ice!
      if (S.sleepSide > 0) { raiseR = 1.05; raiseL = -1.16; }
      else { raiseL = 1.05; raiseR = -1.16; }
    } else {
      raiseR = raiseL = 0.0;
    }
  }
  sp.fR.t = raiseR; sp.fL.t = raiseL;
  const bellyFin = (asleep && S.sleepPose === 'belly' && S.sleepClap > 0) ? (0.15 + 1.60 * sleepClapPulse) : 0;
  const baseFin = rolling ? 0.35 : bellyFin;
  if (asleep && S.sleepPose === 'side') {
    sp.finR.t = S.sleepSide > 0 ? 0.42 : 0.12;
    sp.finL.t = S.sleepSide > 0 ? 0.12 : 0.42;
  } else {
    sp.finR.t = sp.finL.t = baseFin;
  }
  sp.clapSlide.t = clapSlideT;

  sp.tail.t = asleep ? (Math.sin(tt * 1.45) * 0.04) : (S.wag > 0 ? Math.sin(tt * 20) * 0.48 : (air ? Math.sin(tt * 26) * 0.3 : Math.sin(tt * 1.4) * 0.07));
  const earWig = S.happy > 0 ? Math.sin(tt * 12) * 0.12 : 0;
  sp.earR.t = (dragging ? 0.35 : 0.04) + earWig; sp.earL.t = (dragging ? 0.35 : 0.04) - earWig;

  // Side-sleep breathing and calls. Clap and yawn use timed overrides below.
  let mouthT = 0;
  if (asleep && S.sleepPose === 'side') mouthT = 0.75 + 0.22 * Math.sin(tt * 1.45);
  else if (S.mouth > 0 && S.mode === 'idle') mouthT = 0.88;
  sp.mouth.t = mouthT;

  // apple inertia
  const accScale = 1 / (1800 * k());
  sp.aRZ.v += clamp(accX * accScale, -30, 30) * dt * 12;
  sp.aY.v += clamp(accY / (14000 * k()), -2, 2) * dt * 12;

  // step springs
  for (const key in sp) sp[key].step(dt);
  P.sq = clamp(sp.sq.x, -0.35, 0.45); P.round = clamp(sp.round.x, 0, 1);
  P.yaw = sp.yaw.x; P.pitch = sp.pitch.x; P.roll = sp.roll.x;
  P.iceAmt = Math.max(0, sp.ice.x);
  P.spin = (rolling && S.roll && S.roll.phase === 'rolling') ? S.roll.angle : (sp.spin.x + flipSpin);
  P.fR = sp.fR.x; P.fL = sp.fL.x; P.finR = sp.finR.x; P.finL = sp.finL.x; P.clapSlide = sp.clapSlide.x;
  P.tail = sp.tail.x; P.earR = sp.earR.x; P.earL = sp.earL.x; P.mouth = sp.mouth.x;
  P.aRZ = clamp(sp.aRZ.x, -0.6, 0.6); P.aRX = clamp(sp.aRX.x, -0.4, 0.4); P.aY = clamp(sp.aY.x, -0.1, 0.1);

  if (asleep) P.eyes = S.sleepPose === 'sit' ? 'sleepArc' : 'sleepLine';
  else if (clap || doze.weight) P.eyes = 'open';
  else if (S.happy > 0) P.eyes = 'happy';
  else P.eyes = 'open';
  P.blink = S.blink > 0 ? Math.sin((1 - S.blink / 0.15) * Math.PI) : 0;
  P.wide = dragging ? 1 : (S.wide > 0 ? S.wide : 0);

  P.lid = 0;
  if (clap) {
    // Contact closes the jaw. Keep the eyes open except for the anticipation blink.
    P.yaw = THREE.MathUtils.lerp(P.yaw, .065*Math.sin(5*elapsed), clap);
    P.pitch = THREE.MathUtils.lerp(P.pitch, -.18 + .18*close, clap);
    P.roll = THREE.MathUtils.lerp(P.roll, .032*Math.sin(6*elapsed), clap);
    P.mouth = clap * (1 - pulse(phase, -.45, -.14, .12, .48));
    P.blink = pulse(elapsed,.025,.09,.132,.20);
    P.wide = .3*clap;
  } else if (doze.weight) {
    const { weight, yawn, nod, closed } = doze;
    P.yaw = THREE.MathUtils.lerp(P.yaw, -.166 + .045*Math.sin(tt*1.8), weight);
    P.pitch = THREE.MathUtils.lerp(P.pitch, .048 - .35*yawn + .22*nod, weight);
    P.roll = THREE.MathUtils.lerp(P.roll, -.043 - .052*nod, weight);
    P.mouth = yawn;
    // Counter-rotate the supporting flippers as the face nods forward.
    P.fR += weight*(.36*nod - .32*yawn);
    P.fL += weight*(.36*nod - .32*yawn);
    P.lid = weight*(.81 + .075*Math.sin(tt*2.3));
    P.blink = Math.min(1, Math.max(nod,closed)*1.18);
    if (closed > .78) P.eyes = 'yawn';
    if (nod > .77) P.eyes = 'sleepArc';
    P.earR -= .17*weight*(1-yawn); P.earL -= .17*weight*(1-yawn);
  }

  // zzz + gentle falling snowflakes while sleeping on the ice floe!
  if (asleep) {
    S.zT -= dt;
    if (S.zT <= 0) {
      S.zT = 1.9;
      const h = headPos();
      fx('Z', 'zzz', h.x + (S.sleepPose === 'side' ? -20 * S.sleepSide : 24), h.y + 20, { size: rand(16, 24) });
    }
    S.snowT -= dt;
    if (S.snowT <= 0) {
      S.snowT = rand(0.24, 0.55);
      const sx = S.x + rand(-1.55 * ppu, 1.55 * ppu);
      const sy = S.y - rand(2.2 * ppu, 2.9 * ppu);
      const common = { sway: rand(-14, 14), dx: rand(-18, 18), dur: rand(2.6, 3.8).toFixed(2) };
      if (Math.random() < 0.85) {
        // Mostly soft white snow dots of varied sizes & depth opacity
        fx('', 'snow-dot', sx, sy, { ...common, dot: rand(3.2, 6.8), op: rand(0.45, 0.95).toFixed(2) });
      } else {
        // Occasional delicate snowflake shape
        fx(Math.random() < 0.6 ? '❄' : '✻', 'snow', sx, sy, { ...common, size: rand(9, 13) });
      }
    }
  }
}

let lastZone = { x: -9999, y: -9999, r: 0, f: 0 };
function syncPetZone(hx, hy, hr) {
  if (SNAP) return;
  const zx = Math.round(hx);
  const zy = Math.round(hy);
  const zr = Math.round(hr + 12); // unlock 12px outside #hitpad so window is solid BEFORE cursor reaches pet
  lastZone.f++;
  if (Math.abs(zx - lastZone.x) > 1 || Math.abs(zy - lastZone.y) > 1 || Math.abs(zr - lastZone.r) > 1 || lastZone.f % 30 === 0) {
    lastZone.x = zx; lastZone.y = zy; lastZone.r = zr;
    window.pet.petZone({ x: zx, y: zy, r: zr });
  }
}

function render() {
  applyPose();
  renderer.render(scene, camera);
  cv.style.transform = `translate3d(${(S.x - C / 2).toFixed(2)}px, ${(S.y - groundPx).toFixed(2)}px, 0)`;
  const hx = S.x, hy = S.y - (1.04 + P.bounceY) * ppu, hr = 1.26 * ppu;
  if (hitpadEl && !SNAP) {
    const d = (hr * 2).toFixed(1);
    hitpadEl.style.width = d + 'px';
    hitpadEl.style.height = d + 'px';
    hitpadEl.style.transform = `translate3d(${(hx - hr).toFixed(1)}px, ${(hy - hr).toFixed(1)}px, 0)`;
  }
  const h = Math.max(0, floorY() - S.y), f = clamp(1 - h / (5 * ppu), 0, 1);
  const w = 2.15 * ppu * (0.45 + 0.55 * f), hh = 0.48 * ppu * (0.45 + 0.55 * f);
  shadowEl.style.cssText = `width:${w}px;height:${hh}px;left:${S.x - w / 2}px;top:${floorY() - hh / 2 - 2}px;opacity:${(0.25 + 0.75 * f).toFixed(2)}`;
  syncPetZone(hx, hy, hr);
}

// ---------------------------------------------------------------- picking / mouse (1/255 solid #hitpad + unified PointerEvents!)
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function hitTest(px, py) {
  if (!rig) return null;
  const cx = px - (S.x - C / 2), cy = py - (S.y - groundPx);
  if (cx >= 0 && cy >= 0 && cx <= C && cy <= C) {
    ndc.set((cx / C) * 2 - 1, -(cy / C) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    rig.root.updateMatrixWorld(true);
    const meshes = rig.pickables.filter((p) => p.tag !== 'apple' || rig.apple.visible).map((p) => p.mesh);
    const hits = ray.intersectObjects(meshes, false);
    if (hits.length) return rig.pickables.find((p) => p.mesh === hits[0].object).tag;
  }
  // Exact match with #hitpad + halo so any press on #hitpad is 100% guaranteed to grab Spheal
  if (Math.hypot(px - S.x, py - (S.y - (1.04 + P.bounceY) * ppu)) <= 1.36 * ppu) return 'body';
  return null;
}

let lastCur = { x: 0, y: 0 };
let zeroBtnStreak = 0;
function setDraggingClass(on) {
  if (stage) stage.classList.toggle('dragging', !!on);
}

function handleMove(px, py) {
  const d = Math.hypot(px - lastCur.x, py - lastCur.y); lastCur = { x: px, y: py }; S.cur = { x: px, y: py };
  if (d > 1) activity();
  if (S.mode !== 'drag') S.hit = hitTest(px, py);
  if (S.hit && S.mode !== 'drag' && !S.down) S.petE = Math.min(1.2, S.petE + Math.min(d, 80) / 500);
  if (S.down && S.mode !== 'drag' && Math.hypot(px - S.down.x, py - S.down.y) > 3) {
    wake(); if (S.mode === 'roll') stopRoll();
    S.mode = 'drag'; S.clap = 0; S.flip = null; S.applePop = null; S.hops = 0; S.hopTarget = undefined; S.crouch = 0; S.pendingHop = null;
    S.grab = { x: S.x - S.down.x, y: S.y - S.down.y }; S.vx = S.vy = 0; S.down.dragged = true; S.down.dragT0 = performance.now();
    zeroBtnStreak = 0;
    setDraggingClass(true);
    window.pet.dragLock(true);
    sfx.squeak();
  }
}
function onCursor(p) { handleMove(p.x, p.y); }

function endDrag(px, py, cancelled = false) {
  const d = S.down; S.down = null; zeroBtnStreak = 0;
  setDraggingClass(false);
  window.pet.dragLock(false);
  if (S.mode === 'drag') {
    S.mode = 'air'; S.vx = clamp(S.vx, -2400, 2400); S.vy = clamp(S.vy, -2400, 2400);
    if (cancelled) S.vx = S.vy = 0;
  } else if (!cancelled && d && !d.dragged) poke(d.tag);
  S.hit = hitTest(px, py);
}

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  e.preventDefault();
  S.cur = { x: e.clientX, y: e.clientY };
  const tag = hitTest(e.clientX, e.clientY) || (e.target === hitpadEl ? 'body' : null);
  if (!tag) return;
  S.hit = tag;
  S.down = { x: e.clientX, y: e.clientY, tag, dragged: false, dragT0: performance.now(), ptype: e.pointerType };
  zeroBtnStreak = 0;
  setDraggingClass(true); // entire stage becomes 1/255 solid so fast flicks never drop through to background apps
  window.pet.dragLock(true);
  activity();
});
window.addEventListener('pointermove', (e) => {
  if (S.down && S.down.ptype === 'mouse' && (e.buttons & 1) === 0 && (performance.now() - S.down.dragT0 > 120)) {
    zeroBtnStreak++;
    if (zeroBtnStreak >= 2) { endDrag(e.clientX, e.clientY); return; }
  } else {
    zeroBtnStreak = 0;
  }
  handleMove(e.clientX, e.clientY);
});
window.addEventListener('pointerup', (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  if (S.down || S.mode === 'drag') endDrag(e.clientX, e.clientY);
});
function cancelPress() {
  if (S.down || S.mode === 'drag') endDrag(S.cur.x, S.cur.y, true);
}
window.addEventListener('pointercancel', cancelPress);
document.addEventListener('visibilitychange', () => {
  // A release while hidden may never reach the renderer.
  if (document.hidden) cancelPress();
});
window.addEventListener('resize', () => {
  S.W = window.innerWidth;
  S.H = window.innerHeight;
  if (onFloor()) S.y = floorY();
});
window.addEventListener('dblclick', () => { if (S.hit) startFlip(); });
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  S.down = null; setDraggingClass(false); window.pet.dragLock(false);
  if (S.hit || e.target === hitpadEl || hitTest(e.clientX, e.clientY)) window.pet.showMenu();
});

// ---------------------------------------------------------------- boot
function applySettings(s) {
  const prev = S.set.scale;
  Object.assign(S.set, s);
  if (s.appleChance === undefined && s.apple !== undefined) S.set.appleChance = !!s.apple;
  setSound(S.set.sound);
  if (!S.set.appleChance && S.apple && S.apple.state !== 'fall') dropApple();
  if (S.set.scale !== prev || !S._sized) { setCanvasSize(CANVAS_PX[S.set.scale] || CANVAS_PX.m); S._sized = true; }
}

async function main() {
  // Register IPC listeners BEFORE any async awaits so initial settings & bounds are never missed!
  if (!SNAP) {
    window.pet.onSettings(applySettings);
    window.pet.onBounds((b) => { S.W = b.w; S.H = b.h; if (onFloor()) S.y = floorY(); });
    window.pet.onCursor(onCursor);
    window.pet.onMenuClosed(() => {
      S.down = null; setDraggingClass(false);
      if (S.mode === 'drag') S.mode = 'air';
      window.pet.dragLock(false);
      S.hit = hitTest(S.cur.x, S.cur.y);
    });
    window.pet.onCmd(({ cmd }) => {
      activity(); S.down = null; setDraggingClass(false); window.pet.dragLock(false);
      if (cmd === 'clap') startClap();
      else if (cmd === 'roll') startRoll();
      else if (cmd === 'flip') startFlip();
      else if (cmd === 'apple') toggleAppleManual();
      else if (cmd === 'squeak') { wake(); S.happy = 1.2; S.mouth = 0.8; sfx.squeak(); sp.sq.v -= 4; }
      else if (cmd === 'doze') startDoze();
      else if (cmd === 'sleepBelly') startSleep('belly');
      else if (cmd === 'sleepSide') startSleep('side');
      else if (cmd === 'toggleSleep') toggleSleep();
    });
  }

  const [init, buf, iceBuf, cryBufs] = await Promise.all([
    SNAP ? Promise.resolve(null) : window.pet.getInit(),
    window.pet.readModel(),
    window.pet.readIce(),
    window.pet.readCries(),
  ]);
  rig = await buildSpheal(buf);
  scene.add(rig.root);
  iceFloe = await buildIceFloe(iceBuf);
  scene.add(iceFloe);
  loadCries(cryBufs);

  if (SNAP) { setCanvasSize(C); return snapshot(); }

  if (init) {
    if (init.bounds) { S.W = init.bounds.w; S.H = init.bounds.h; }
    if (init.settings) applySettings(init.settings);
  }
  if (!S._sized) { setCanvasSize(CANVAS_PX[S.set.scale] || CANVAS_PX.m); S._sized = true; }
  S.x = S.W * 0.7; S.y = -2 * ppu; S.mode = 'air'; // drop in from the top (no apple by default)

  let last = performance.now();
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (dt > 0) {
      update(dt);
      if (S.cur.x > -9000 && S.mode !== 'drag') S.hit = hitTest(S.cur.x, S.cur.y);
    }
    if (DEBUG && (S._f = (S._f || 0) + 1) % 120 === 0) console.log('dbg', JSON.stringify({ x: S.x | 0, y: S.y | 0, mode: S.mode, apple: S.apple?.state || null, C }));
    render(); requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

// ---------------------------------------------------------------- snapshot mode (dev preview)
async function snapshot() {
  const poses = {
    sleep_side_round: { appleVisible: false, round: 1, sq: -0.004, iceAmt: 1, bounceY: 0.25, eyes: 'sleepLine', yaw: -0.34, pitch: -0.08, roll: 1.28, spin: -0.06, mouth: 0.92, fR: 1.05, fL: -1.16, finR: 0.42, finL: 0.12 },
    sleep_side_round_mir: { appleVisible: false, round: 1, sq: -0.004, iceAmt: 1, bounceY: 0.25, eyes: 'sleepLine', yaw: 0.34, pitch: -0.08, roll: -1.28, spin: -0.06, mouth: 0.92, fR: -1.16, fL: 1.05, finR: 0.12, finL: 0.42 },
    roll_round: { appleVisible: false, round: 1, yaw: 1.32, spin: 1.05, fR: 0.32, fL: 0.32, fin: 0.35 },
  };
  const base = { ...P };
  for (const [name, o] of Object.entries(poses)) {
    Object.assign(P, base, o);
    P.appleFree = o.free || null;
    applyPose(); renderer.render(scene, camera);
    window.pet.savePng(`${name}.png`, cv.toDataURL('image/png'));
    await new Promise((r) => setTimeout(r, 60));
  }
  // Also export a crisp transparent-background Spheal portrait for the .exe & tray icon
  renderer.setClearColor(0x000000, 0);
  Object.assign(P, base, { appleVisible: false, yaw: 0.14 });
  applyPose(); renderer.render(scene, camera);
  window.pet.savePng('icon_raw.png', cv.toDataURL('image/png'));
  await new Promise((r) => setTimeout(r, 60));
  window.pet.snapDone();
}

main().catch((e) => { console.error(e); document.body.style.background = '#fdd'; document.body.textContent = String(e && e.stack || e); });

