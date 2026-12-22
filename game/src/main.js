// PASAR MALAM GP — a kart race through a Southeast Asian night market.
//
// Eight karts, three laps of a circuit threaded between food stalls, palm
// trees and a lit ferris wheel. Drift through the S-curves to charge a
// boost, grab the floating item boxes for a chilli boost, a dropped durian,
// an iced-tea shield or a firecracker, and cross the chequered line first.
//
// Everything is drawn with canvas paths at run time: no images, no fonts, no
// network. Sound is synthesised in audio.js. Deterministic screenshot states
// live behind ?shot=start|midrace|item|finish&seed=N, and ?sim=fast|slow
// runs a whole autopilot race headlessly for verification.

import { SoundBank } from './audio.js';

const VIEW_W = 1280;
const VIEW_H = 720;
const TOTAL_LAPS = 3;
const KART_COUNT = 8;
const TRACK_HALF = 102; // half the asphalt width, world pixels

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const sound = new SoundBank();

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
const SIM = params.get('sim');
const SEED = Number(params.get('seed') || 7) >>> 0;

// Small deterministic RNG so screenshots and stall layouts never change
// between loads; live races reseed it from the clock.
let rngState = SEED || 1;
function rand() {
  rngState ^= rngState << 13; rngState >>>= 0;
  rngState ^= rngState >> 17;
  rngState ^= rngState << 5; rngState >>>= 0;
  return rngState / 4294967296;
}
function randRange(lo, hi) { return lo + rand() * (hi - lo); }
function pick(list) { return list[Math.floor(rand() * list.length) % list.length]; }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function angleWrap(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function fmtTime(sec) {
  if (!isFinite(sec)) return '--:--.-';
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

// ---------------------------------------------------------------- track ----
// The circuit as a closed Catmull-Rom spline through these control points:
// a long market straight along the bottom, a tight hairpin on the east side,
// an S-curve across the top past the stalls, and a sweeping west bend.
const CONTROL = [
  [350, 1520], [950, 1565], [1600, 1520], [2050, 1380], [2320, 1080],
  [2270, 750], [1970, 555], [1610, 645], [1320, 495], [1010, 625],
  [710, 515], [425, 645], [295, 955], [330, 1285],
];

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

const SAMPLES_PER_SEGMENT = 42;
let samples = []; // {x, y, tx, ty, nx, ny, curve} — index 0 is the finish line
{
  const raw = [];
  for (let i = 0; i < CONTROL.length; i++) {
    const p0 = CONTROL[(i - 1 + CONTROL.length) % CONTROL.length];
    const p1 = CONTROL[i];
    const p2 = CONTROL[(i + 1) % CONTROL.length];
    const p3 = CONTROL[(i + 2) % CONTROL.length];
    for (let j = 0; j < SAMPLES_PER_SEGMENT; j++) raw.push(catmull(p0, p1, p2, p3, j / SAMPLES_PER_SEGMENT));
  }
  // Rotate so sample 0 sits on the bottom straight: that is the finish line,
  // and progress counting from there makes lap maths trivial.
  let finishAt = 0, best = Infinity;
  raw.forEach(([x, y], i) => {
    const d = (x - 985) ** 2 + (y - 1565) ** 2;
    if (d < best) { best = d; finishAt = i; }
  });
  const rotated = raw.slice(finishAt).concat(raw.slice(0, finishAt));
  samples = rotated.map(([x, y], i) => {
    const [px, py] = rotated[(i - 1 + rotated.length) % rotated.length];
    const [nx2, ny2] = rotated[(i + 1) % rotated.length];
    let tx = nx2 - px, ty = ny2 - py;
    const len = Math.hypot(tx, ty) || 1;
    tx /= len; ty /= len;
    return { x, y, tx, ty, nx: -ty, ny: tx, curve: 0 };
  });
  // Curvature estimate per sample: how much the tangent turns over the next
  // stretch. The AI uses it to brake for the hairpin instead of the wall.
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    const b = samples[(i + 26) % samples.length];
    a.curve = Math.abs(angleWrap(Math.atan2(b.ty, b.tx) - Math.atan2(a.ty, a.tx)));
  }
}
const TRACK_N = samples.length;
const TRACK_BOUNDS = samples.reduce(
  (b, s) => ({ minX: Math.min(b.minX, s.x), maxX: Math.max(b.maxX, s.x), minY: Math.min(b.minY, s.y), maxY: Math.max(b.maxY, s.y) }),
  { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
);

function sampleAt(progress) {
  const i = ((Math.floor(progress) % TRACK_N) + TRACK_N) % TRACK_N;
  return samples[i];
}
function pointAt(progress, lateral) {
  const s = sampleAt(progress);
  return { x: s.x + s.nx * lateral, y: s.y + s.ny * lateral, angle: Math.atan2(s.ty, s.tx) };
}
// Nearest centreline sample near a kart's last known index (windowed search,
// so a kart can never teleport its progress across the infield).
function nearestSample(x, y, around) {
  let bestI = around, bestD = Infinity;
  for (let off = -34; off <= 34; off++) {
    const i = (((around + off) % TRACK_N) + TRACK_N) % TRACK_N;
    const s = samples[i];
    const d = (s.x - x) ** 2 + (s.y - y) ** 2;
    if (d < bestD) { bestD = d; bestI = i; }
  }
  return { index: bestI, dist: Math.sqrt(bestD) };
}
function distToTrack(x, y) {
  let best = Infinity;
  for (let i = 0; i < TRACK_N; i += 4) {
    const s = samples[i];
    const d = (s.x - x) ** 2 + (s.y - y) ** 2;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

// ------------------------------------------------------------- scenery -----
const STALL_SIGNS = ['SATE', 'ES TEH', 'JAGUNG BAKAR', 'BAKSO', 'MARTABAK', 'KOPI', 'PISANG GORENG', 'NASI GORENG', 'ES CAMPUR', 'ROTI BAKAR', 'SOTO', 'TAHU CRISPY'];
const STALL_COLOURS = ['#ff2e88', '#00c2a8', '#ffb300', '#7c4dff', '#ff5722', '#00b0ff', '#c0ca33', '#ec407a'];
const LIGHT_COLOURS = ['#ff2e88', '#00e5c7', '#ffb300', '#b388ff'];

const stalls = [];
const palms = [];
const lightStrings = [];
{
  // Food stalls line both verges, facing the asphalt.
  for (let i = 6; i < TRACK_N; i += 17) {
    const s = samples[i];
    const side = (i / 17) % 2 === 0 ? 1 : -1;
    const offset = TRACK_HALF + randRange(80, 108);
    stalls.push({
      x: s.x + s.nx * side * offset,
      y: s.y + s.ny * side * offset,
      angle: Math.atan2(-s.ny * side, -s.nx * side),
      sign: STALL_SIGNS[stalls.length % STALL_SIGNS.length],
      colour: STALL_COLOURS[stalls.length % STALL_COLOURS.length],
      w: randRange(96, 126),
    });
  }
  // Palms scattered wherever they are clear of the racing surface.
  let guard = 0;
  while (palms.length < 90 && guard++ < 3000) {
    const x = randRange(TRACK_BOUNDS.minX - 260, TRACK_BOUNDS.maxX + 260);
    const y = randRange(TRACK_BOUNDS.minY - 260, TRACK_BOUNDS.maxY + 260);
    if (distToTrack(x, y) < TRACK_HALF + 46) continue;
    palms.push({ x, y, r: randRange(30, 52), lean: randRange(0, Math.PI * 2) });
  }
  // Strings of festoon lights strung across the track.
  for (let i = 10; i < TRACK_N; i += 31) {
    const s = samples[i];
    lightStrings.push({
      ax: s.x + s.nx * (TRACK_HALF + 34), ay: s.y + s.ny * (TRACK_HALF + 34),
      bx: s.x - s.nx * (TRACK_HALF + 34), by: s.y - s.ny * (TRACK_HALF + 34),
      phase: rand() * Math.PI * 2,
    });
  }
}
const FERRIS = { x: 1030, y: 1115, r: 196 };

// ---------------------------------------------------------------- items ----
const ITEMS = {
  cabai: { name: 'CABAI BOOST', colour: '#ff3d00' },
  durian: { name: 'DURIAN DROP', colour: '#9ccc3c' },
  esteh: { name: 'ES TEH SHIELD', colour: '#ffb300' },
  petasan: { name: 'PETASAN', colour: '#ff2e88' },
};
const ITEM_KEYS = Object.keys(ITEMS);

// Item boxes float in rows across the track at these progress marks.
const BOX_ROWS = [46, 128, 214, 302, 388, 470];
let itemBoxes = [];
function resetItemBoxes() {
  itemBoxes = [];
  for (const row of BOX_ROWS) {
    for (const lateral of [-52, 0, 52]) {
      const p = pointAt(row, lateral);
      itemBoxes.push({ x: p.x, y: p.y, progress: row, lateral, active: true, respawn: 0, spin: rand() * Math.PI * 2 });
    }
  }
}

// ---------------------------------------------------------------- karts ----
const RACERS = [
  { name: 'KAMU', body: '#ff2e88', trim: '#ffd54f', helmet: '#ffffff' },
  { name: 'SARI', body: '#00c2a8', trim: '#ffffff', helmet: '#ffb300' },
  { name: 'BUDI', body: '#ffb300', trim: '#4e342e', helmet: '#ff5722' },
  { name: 'MEI', body: '#7c4dff', trim: '#b9f6ca', helmet: '#00e5c7' },
  { name: 'ARIF', body: '#00b0ff', trim: '#ffffff', helmet: '#ff2e88' },
  { name: 'LINA', body: '#ff5722', trim: '#ffe082', helmet: '#7c4dff' },
  { name: 'JOKO', body: '#c0ca33', trim: '#33691e', helmet: '#ffffff' },
  { name: 'RINA', body: '#ec407a', trim: '#81d4fa', helmet: '#ffb300' },
];

let karts = [];
let hazards = [];   // dropped durians
let particles = [];
let confetti = [];
let race = null;

function makeKart(index) {
  const spec = RACERS[index];
  return {
    index, name: spec.name, body: spec.body, trim: spec.trim, helmet: spec.helmet,
    isPlayer: index === 0,
    x: 0, y: 0, angle: 0, speed: 0, vx: 0, vy: 0,
    sampleIndex: 0, progress: 0, lap: 1, rank: index + 1,
    skill: index === 0 ? 1 : randRange(0.875, 0.968),
    lane: randRange(-46, 46), laneTimer: randRange(2, 6),
    item: null, itemTimer: 0,
    boost: 0, spin: 0, shield: 0, driftCharge: 0, drifting: false, driftDir: 0,
    offTrack: false, finished: false, finishTime: Infinity, bestLap: Infinity, lapStart: 0,
    steerVis: 0, wheelSpin: 0,
  };
}

// Grid slots: two columns staggered behind the finish line, player in P5 so
// there is a field to fight through from the first corner.
function gridSlot(slot) {
  const row = Math.floor(slot / 2);
  const col = slot % 2 === 0 ? -42 : 42;
  return { progress: -12 - row * 8.5, lateral: col };
}

function resetRace(seedLive) {
  if (seedLive) rngState = (Date.now() % 2147483647) >>> 0 || 1;
  karts = RACERS.map((_, i) => makeKart(i));
  const order = [1, 2, 3, 4, 0, 5, 6, 7]; // slot -> kart index
  order.forEach((kartIndex, slot) => {
    const kart = karts[kartIndex];
    const g = gridSlot(slot);
    const p = pointAt(g.progress, g.lateral);
    kart.x = p.x; kart.y = p.y; kart.angle = p.angle;
    kart.progress = g.progress;
    kart.sampleIndex = ((Math.round(g.progress) % TRACK_N) + TRACK_N) % TRACK_N;
    kart.rank = slot + 1;
  });
  hazards = [];
  particles = [];
  confetti = [];
  resetItemBoxes();
  race = {
    phase: 'title', // title | countdown | racing | finished
    countdown: 3.999, countShown: 4,
    time: 0, banner: '', bannerTimer: 0,
    playerLapShown: 1, results: null, shake: 0, paused: false,
  };
  updateRanks();
}

// ---------------------------------------------------------------- input ----
const keys = new Set();
let itemQueued = false;

addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  keys.add(k);
  sound.unlock();
  if (k === 'enter') primaryAction();
  if (k === 'e') itemQueued = true;
  if (k === 'm') announce(sound.toggleMute() ? 'Sound off' : 'Sound on');
  if (k === 'p' && race.phase === 'racing') race.paused = !race.paused;
  if (k === 'r' && (race.phase === 'racing' || race.phase === 'finished')) startCountdown();
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('pointerdown', () => {
  sound.unlock();
  if (race.phase === 'title' || race.phase === 'finished') primaryAction();
  else itemQueued = true;
});

function announce(text) { statusEl.textContent = text; }
function primaryAction() {
  if (race.phase === 'title' || race.phase === 'finished') startCountdown();
}
function startCountdown() {
  const keepPhase = race.phase;
  resetRace(true);
  race.phase = 'countdown';
  race.countdown = 3.999;
  race.countShown = 4;
  announce('On the grid. Three, two, one…');
  void keepPhase;
}
function playerInput() {
  return {
    throttle: keys.has('arrowup') || keys.has('w') ? 1 : 0,
    brake: keys.has('arrowdown') || keys.has('s') ? 1 : 0,
    steer: (keys.has('arrowleft') || keys.has('a') ? -1 : 0) + (keys.has('arrowright') || keys.has('d') ? 1 : 0),
    drift: keys.has('shift') || keys.has(' '),
  };
}

// ------------------------------------------------------------- gameplay ----
function showBanner(text, seconds = 1.8) {
  race.banner = text;
  race.bannerTimer = seconds;
}

function grantItem(kart) {
  // Racers further back draw stronger items more often, so the field stays
  // bunched and a bad first lap is never the end of the story.
  const behind = clamp((kart.rank - 1) / (KART_COUNT - 1), 0, 1);
  const weights = { cabai: 2 + behind * 4, durian: 2.4, esteh: 2, petasan: 1.2 + behind * 2.2 };
  let total = 0;
  for (const key of ITEM_KEYS) total += weights[key];
  let roll = rand() * total;
  for (const key of ITEM_KEYS) {
    roll -= weights[key];
    if (roll <= 0) { kart.item = key; break; }
  }
  if (!kart.item) kart.item = 'cabai';
  kart.itemTimer = randRange(1.2, 4.2);
  if (kart.isPlayer) {
    sound.pickup();
    announce(`Picked up ${ITEMS[kart.item].name}. Press E to use it.`);
  }
}

function burst(x, y, colour, count, speed, life = 0.6, size = 4) {
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2;
    const v = randRange(speed * 0.3, speed);
    particles.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      life: randRange(life * 0.5, life), maxLife: life, colour, size: randRange(size * 0.5, size),
    });
  }
}

function useItem(kart) {
  if (!kart.item || kart.spin > 0 || kart.finished) return;
  const item = kart.item;
  kart.item = null;
  if (item === 'cabai') {
    kart.boost = Math.max(kart.boost, 2.1);
    burst(kart.x, kart.y, '#ff6d00', 16, 160, 0.5, 5);
    if (kart.isPlayer) sound.boost();
  } else if (item === 'durian') {
    const bx = kart.x - Math.cos(kart.angle) * 44;
    const by = kart.y - Math.sin(kart.angle) * 44;
    hazards.push({ x: bx, y: by, owner: kart.index, age: 0, spin: rand() * Math.PI * 2 });
    if (kart.isPlayer) announce('Durian dropped behind you.');
  } else if (item === 'esteh') {
    kart.shield = 9;
    burst(kart.x, kart.y, '#ffd54f', 14, 120, 0.7, 4);
    if (kart.isPlayer) sound.shield();
  } else if (item === 'petasan') {
    burst(kart.x, kart.y, '#ff2e88', 42, 340, 0.8, 6);
    burst(kart.x, kart.y, '#ffd54f', 26, 240, 0.7, 5);
    if (kart.isPlayer) { sound.pop(); race.shake = Math.max(race.shake, 7); }
    for (const other of karts) {
      if (other === kart || other.finished) continue;
      const d = Math.hypot(other.x - kart.x, other.y - kart.y);
      if (d < 205) hitKart(other, kart);
    }
  }
}

function hitKart(kart, byKart) {
  if (kart.shield > 0) {
    kart.shield = 0;
    burst(kart.x, kart.y, '#81d4fa', 18, 180, 0.6, 4);
    if (kart.isPlayer) announce('Your es teh shield soaked the hit!');
    return;
  }
  kart.spin = 1.15;
  kart.speed *= 0.25;
  burst(kart.x, kart.y, '#b9f6ca', 20, 200, 0.7, 5);
  if (kart.isPlayer) {
    sound.slip();
    race.shake = Math.max(race.shake, 6);
    announce(byKart ? `${byKart.name} caught you!` : 'You slipped on a durian!');
  }
}

// AI: chase a point up the centreline in the kart's chosen lane, brake by
// curvature, and keep a light rubber band to the player so races stay close
// without ever feeling scripted.
function aiInput(kart, dt) {
  kart.laneTimer -= dt;
  if (kart.laneTimer <= 0) {
    kart.laneTimer = randRange(2.5, 6);
    kart.lane = randRange(-52, 52);
  }
  // Dodge a durian sitting in the lane ahead.
  for (const h of hazards) {
    const dx = h.x - kart.x, dy = h.y - kart.y;
    const ahead = dx * Math.cos(kart.angle) + dy * Math.sin(kart.angle);
    const side = -dx * Math.sin(kart.angle) + dy * Math.cos(kart.angle);
    if (ahead > 0 && ahead < 130 && Math.abs(side) < 42) {
      kart.lane = clamp(kart.lane + (side > 0 ? -64 : 64), -62, 62);
    }
  }
  const lookAhead = 13 + kart.speed * 0.045;
  const target = pointAt(kart.progress + lookAhead, kart.lane);
  const desired = Math.atan2(target.y - kart.y, target.x - kart.x);
  const diff = angleWrap(desired - kart.angle);
  const curveAhead = sampleAt(kart.progress + 22).curve;
  const player = karts[0];
  const gap = clamp((player.progress - kart.progress) / 220, -1, 1);
  const rubber = 1 + gap * 0.055;
  let topSpeed = 438 * kart.skill * rubber;
  topSpeed *= clamp(1.12 - curveAhead * 0.62, 0.52, 1);
  return {
    throttle: kart.speed < topSpeed ? 1 : 0,
    brake: kart.speed > topSpeed + 46 ? 1 : 0,
    steer: clamp(diff * 2.4, -1, 1),
    drift: Math.abs(diff) > 0.62 && kart.speed > 265,
    topSpeed,
  };
}

const PLAYER_TOP = 442;
function stepKart(kart, input, dt) {
  if (kart.finished) {
    // Finished karts cruise on so the results backdrop stays alive.
    input = { throttle: 0.4, brake: 0, steer: 0, drift: false };
  }
  kart.boost = Math.max(0, kart.boost - dt);
  kart.shield = Math.max(0, kart.shield - dt);
  if (kart.spin > 0) {
    kart.spin -= dt;
    kart.angle += dt * 9;
    kart.speed = Math.max(0, kart.speed - 320 * dt);
  } else {
    const topBase = input.topSpeed || PLAYER_TOP;
    let top = topBase + (kart.boost > 0 ? 168 : 0);
    if (kart.offTrack && kart.boost <= 0) top = Math.min(top, 196);
    if (input.throttle) kart.speed += (kart.boost > 0 ? 330 : 238) * dt;
    else kart.speed -= 62 * dt;
    if (input.brake) kart.speed -= (kart.speed > 24 ? 330 : 130) * dt;
    if (kart.speed > top) kart.speed = Math.max(top, kart.speed - 210 * dt);
    kart.speed = clamp(kart.speed, -88, 640);

    // Steering bites harder with speed; drifting trades grip for angle and
    // banks charge that pays out as a boost when the drift is released.
    const speedFactor = clamp(Math.abs(kart.speed) / 240, 0, 1);
    const wantsDrift = input.drift && Math.abs(input.steer) > 0.1 && kart.speed > 215;
    if (wantsDrift && !kart.drifting) { kart.drifting = true; kart.driftDir = Math.sign(input.steer); kart.driftCharge = 0; }
    if (kart.drifting) {
      if (!input.drift || kart.speed < 150) {
        if (kart.driftCharge > 0.55) {
          kart.boost = Math.max(kart.boost, 0.7 + kart.driftCharge * 0.55);
          burst(kart.x, kart.y, '#40c4ff', 18, 190, 0.55, 5);
          if (kart.isPlayer) sound.boost();
        }
        kart.drifting = false;
        kart.driftCharge = 0;
      } else {
        kart.driftCharge = Math.min(2.2, kart.driftCharge + dt);
        kart.speed -= 26 * dt;
        if (rand() < 0.75) {
          particles.push({
            x: kart.x - Math.cos(kart.angle) * 20, y: kart.y - Math.sin(kart.angle) * 20,
            vx: randRange(-50, 50), vy: randRange(-50, 50),
            life: 0.4, maxLife: 0.4, colour: kart.driftCharge > 1.1 ? '#ff9100' : '#cfd8dc', size: randRange(3, 6),
          });
        }
      }
    }
    const turnRate = (kart.drifting ? 3.05 : 2.15) * speedFactor;
    kart.angle += input.steer * turnRate * dt * (kart.speed < 0 ? -1 : 1);
    kart.steerVis = lerp(kart.steerVis, input.steer, 0.2);
  }

  // Velocity blends toward the heading; while drifting the blend is lazy,
  // which is what makes the kart slide sideways through a corner.
  const grip = kart.drifting ? 2.1 : 7.5;
  const hvx = Math.cos(kart.angle) * kart.speed;
  const hvy = Math.sin(kart.angle) * kart.speed;
  const blend = 1 - Math.exp(-grip * dt);
  kart.vx = lerp(kart.vx, hvx, blend);
  kart.vy = lerp(kart.vy, hvy, blend);
  kart.x += kart.vx * dt;
  kart.y += kart.vy * dt;
  kart.wheelSpin += kart.speed * dt * 0.09;

  if (kart.boost > 0 && rand() < 0.9) {
    particles.push({
      x: kart.x - Math.cos(kart.angle) * 30, y: kart.y - Math.sin(kart.angle) * 30,
      vx: -kart.vx * 0.35 + randRange(-36, 36), vy: -kart.vy * 0.35 + randRange(-36, 36),
      life: 0.32, maxLife: 0.32, colour: pick(['#ff6d00', '#ffb300', '#ff3d00']), size: randRange(5, 10),
    });
  }

  // Progress along the centreline, unwrapped so laps count cleanly.
  const near = nearestSample(kart.x, kart.y, kart.sampleIndex);
  let delta = near.index - kart.sampleIndex;
  if (delta > TRACK_N / 2) delta -= TRACK_N;
  if (delta < -TRACK_N / 2) delta += TRACK_N;
  kart.sampleIndex = near.index;
  kart.progress += delta;
  kart.offTrack = near.dist > TRACK_HALF + 6;
  const newLap = clamp(Math.floor(kart.progress / TRACK_N) + 1, 1, TOTAL_LAPS);
  if (newLap !== kart.lap && race.phase === 'racing') {
    const lapTime = race.time - kart.lapStart;
    if (kart.lapStart > 0) kart.bestLap = Math.min(kart.bestLap, lapTime);
    kart.lapStart = race.time;
    kart.lap = newLap;
    if (kart.isPlayer) {
      sound.lap();
      showBanner(newLap === TOTAL_LAPS ? 'FINAL LAP!' : `LAP ${newLap}`, 1.9);
      announce(newLap === TOTAL_LAPS ? 'Final lap!' : `Lap ${newLap} of ${TOTAL_LAPS}`);
    }
  }
  if (!kart.finished && kart.progress >= TOTAL_LAPS * TRACK_N && race.phase === 'racing') {
    kart.finished = true;
    kart.finishTime = race.time;
    const lapTime = race.time - kart.lapStart;
    if (kart.lapStart > 0) kart.bestLap = Math.min(kart.bestLap, lapTime);
    burst(kart.x, kart.y, kart.body, 30, 260, 0.9, 6);
    if (kart.isPlayer) finishRace();
    else announce(`${kart.name} finished.`);
  }
}

function updateRanks() {
  const sorted = [...karts].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.progress - a.progress;
  });
  sorted.forEach((kart, i) => { kart.rank = i + 1; });
  return sorted;
}

function finishRace() {
  race.phase = 'finished';
  const sorted = updateRanks();
  // Rivals still running get a projected time from their remaining distance,
  // so the results table is complete the moment the player crosses.
  race.results = sorted.map((kart) => {
    let time = kart.finishTime;
    if (!kart.finished) {
      const remaining = (TOTAL_LAPS * TRACK_N - kart.progress) * 10.2; // ~px left
      time = race.time + remaining / Math.max(210, kart.speed || 300);
    }
    return { kart, time };
  }).sort((a, b) => a.time - b.time);
  race.results.forEach((row, i) => { row.kart.rank = i + 1; });
  const playerRank = karts[0].rank;
  sound.fanfare(playerRank === 1);
  announce(playerRank === 1 ? 'You win the Pasar Malam GP!' : `Finished ${playerRank} of ${KART_COUNT}.`);
  if (playerRank === 1) {
    for (let i = 0; i < 160; i++) {
      confetti.push({
        x: randRange(0, VIEW_W), y: randRange(-VIEW_H, 0),
        vx: randRange(-36, 36), vy: randRange(90, 230),
        rot: rand() * Math.PI, vr: randRange(-4, 4),
        colour: pick(LIGHT_COLOURS.concat(['#ffffff', '#ffd54f'])),
        w: randRange(5, 10), h: randRange(8, 15),
      });
    }
  }
}

function stepRace(dt) {
  if (race.phase === 'countdown') {
    race.countdown -= dt;
    const shown = Math.ceil(race.countdown);
    if (shown !== race.countShown && shown >= 0) {
      race.countShown = shown;
      sound.countBeep(shown === 0);
      if (shown === 0) {
        race.phase = 'racing';
        race.time = 0;
        karts.forEach((k) => { k.lapStart = 0; });
        showBanner('GO!', 0.9);
        announce('Go! Three laps — good luck.');
      }
    }
    return;
  }
  if (race.phase !== 'racing' && race.phase !== 'finished') return;
  if (race.paused) return;
  if (race.phase === 'racing') race.time += dt;
  race.bannerTimer = Math.max(0, race.bannerTimer - dt);
  race.shake = Math.max(0, race.shake - dt * 22);

  for (const kart of karts) {
    let input;
    if (kart.isPlayer && race.phase === 'racing' && !SIM) {
      input = playerInput();
      if (itemQueued) { useItem(kart); itemQueued = false; }
    } else {
      input = aiInput(kart, dt);
      if (kart.item && race.phase === 'racing') {
        kart.itemTimer -= dt;
        if (kart.itemTimer <= 0) useItem(kart);
      }
    }
    stepKart(kart, input, dt);
  }

  // Soft kart-to-kart contact: push apart, scrub a little speed.
  for (let i = 0; i < karts.length; i++) {
    for (let j = i + 1; j < karts.length; j++) {
      const a = karts[i], b = karts[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.01 && d < 46) {
        const push = (46 - d) / 2;
        const ux = dx / d, uy = dy / d;
        a.x -= ux * push; a.y -= uy * push;
        b.x += ux * push; b.y += uy * push;
        const scrub = 0.985;
        a.speed *= scrub; b.speed *= scrub;
      }
    }
  }

  // Item boxes: drive through one to take it; it returns a few seconds later.
  for (const box of itemBoxes) {
    box.spin += dt * 2.4;
    if (!box.active) {
      box.respawn -= dt;
      if (box.respawn <= 0) box.active = true;
      continue;
    }
    for (const kart of karts) {
      if (kart.item || kart.finished) continue;
      if (Math.hypot(kart.x - box.x, kart.y - box.y) < 40) {
        box.active = false;
        box.respawn = 6;
        grantItem(kart);
        burst(box.x, box.y, '#ffd54f', 14, 170, 0.55, 4);
        break;
      }
    }
  }

  // Dropped durians wait for the next kart that is not their owner.
  hazards = hazards.filter((h) => {
    h.age += dt;
    h.spin += dt * 1.5;
    if (h.age > 26) return false;
    for (const kart of karts) {
      if (kart.index === h.owner && h.age < 1.4) continue;
      if (kart.finished || kart.spin > 0) continue;
      if (Math.hypot(kart.x - h.x, kart.y - h.y) < 34) {
        hitKart(kart, karts[h.owner]);
        return false;
      }
    }
    return true;
  });

  updateRanks();
  const player = karts[0];
  sound.setEngine(clamp(Math.abs(player.speed) / 560, 0, 1), race.phase === 'racing');
}

// -------------------------------------------------------------- drawing ----
let cam = { x: 720, y: 1300, zoom: 0.92 };
let viewTime = 0;

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function text(str, x, y, size, colour, align = 'center', weight = 800) {
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colour;
  ctx.fillText(str, x, y);
}
function outlinedText(str, x, y, size, colour, align = 'center') {
  ctx.font = `900 ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.lineWidth = Math.max(4, size / 7);
  ctx.strokeStyle = 'rgba(16,10,44,0.88)';
  ctx.strokeText(str, x, y);
  ctx.fillStyle = colour;
  ctx.fillText(str, x, y);
}

function drawGround() {
  // Indigo night-market plaza: big paving slabs with a warm centre glow.
  const grad = ctx.createRadialGradient(1300, 1020, 200, 1300, 1020, 2100);
  grad.addColorStop(0, '#2b2160');
  grad.addColorStop(0.55, '#1d1747');
  grad.addColorStop(1, '#120d30');
  ctx.fillStyle = grad;
  ctx.fillRect(cam.x - VIEW_W, cam.y - VIEW_H, VIEW_W * 2, VIEW_H * 2);
  ctx.strokeStyle = 'rgba(140,120,255,0.10)';
  ctx.lineWidth = 2;
  const step = 150;
  const x0 = Math.floor((cam.x - VIEW_W / cam.zoom) / step) * step;
  const y0 = Math.floor((cam.y - VIEW_H / cam.zoom) / step) * step;
  ctx.beginPath();
  for (let x = x0; x < cam.x + VIEW_W / cam.zoom; x += step) { ctx.moveTo(x, cam.y - VIEW_H); ctx.lineTo(x, cam.y + VIEW_H); }
  for (let y = y0; y < cam.y + VIEW_H / cam.zoom; y += step) { ctx.moveTo(cam.x - VIEW_W, y); ctx.lineTo(cam.x + VIEW_W, y); }
  ctx.stroke();
  // Painted plaza medallions in the infield.
  for (const [mx, my, r, c] of [[620, 1010, 120, '#ff2e88'], [1850, 1030, 105, '#00c2a8'], [1300, 330, 90, '#ffb300']]) {
    ctx.strokeStyle = c + '55';
    ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(mx, my, r, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(mx, my, r * 0.68, 0, Math.PI * 2); ctx.stroke();
  }
}

function traceCentreline() {
  ctx.beginPath();
  samples.forEach((s, i) => { if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y); });
  ctx.closePath();
}

function drawTrack() {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // Verge glow, then chequered kerb bands, then the asphalt itself.
  traceCentreline();
  ctx.strokeStyle = 'rgba(255,46,136,0.20)';
  ctx.lineWidth = TRACK_HALF * 2 + 58;
  ctx.stroke();
  traceCentreline();
  ctx.strokeStyle = '#f5f0e6';
  ctx.lineWidth = TRACK_HALF * 2 + 34;
  ctx.stroke();
  traceCentreline();
  ctx.strokeStyle = '#d81b60';
  ctx.lineWidth = TRACK_HALF * 2 + 34;
  ctx.setLineDash([46, 46]);
  ctx.stroke();
  ctx.setLineDash([]);
  const asphalt = ctx.createLinearGradient(0, TRACK_BOUNDS.minY, 0, TRACK_BOUNDS.maxY);
  asphalt.addColorStop(0, '#3a2f6e');
  asphalt.addColorStop(0.5, '#332a63');
  asphalt.addColorStop(1, '#2c2457');
  traceCentreline();
  ctx.strokeStyle = asphalt;
  ctx.lineWidth = TRACK_HALF * 2;
  ctx.stroke();
  // Centre dashes.
  traceCentreline();
  ctx.strokeStyle = 'rgba(255,213,79,0.75)';
  ctx.lineWidth = 6;
  ctx.setLineDash([34, 40]);
  ctx.stroke();
  ctx.setLineDash([]);
  drawTyreStacks();
  drawFinishLine();
}

function drawTyreStacks() {
  // Painted tyre stacks mark the outside of the corners.
  for (let i = 0; i < TRACK_N; i += 9) {
    const s = samples[i];
    if (s.curve < 0.16) continue;
    const turn = Math.sign(angleWrap(Math.atan2(samples[(i + 20) % TRACK_N].ty, samples[(i + 20) % TRACK_N].tx) - Math.atan2(s.ty, s.tx))) || 1;
    const side = -turn;
    const x = s.x + s.nx * side * (TRACK_HALF + 26);
    const y = s.y + s.ny * side * (TRACK_HALF + 26);
    const colours = ['#ff2e88', '#f5f0e6', '#00c2a8'];
    for (let ring = 0; ring < 3; ring++) {
      ctx.fillStyle = colours[(ring + i) % 3];
      ctx.beginPath();
      ctx.arc(x, y, 17 - ring * 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#241b4d';
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2); ctx.fill();
  }
}

function drawFinishLine() {
  const s = samples[0];
  const angle = Math.atan2(s.ty, s.tx);
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(angle);
  // Wide chequered band across the whole asphalt.
  const cols = 8, rows = 3, cellW = 21, cellH = (TRACK_HALF * 2) / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#ffffff' : '#16102e';
      ctx.fillRect(-cellW * rows / 2 + r * cellW, -TRACK_HALF + c * cellH, cellW, cellH);
    }
  }
  ctx.restore();
  // Gantry banner over the line: two posts and a lit sign.
  const px = s.nx, py = s.ny;
  for (const side of [-1, 1]) {
    const gx = s.x + px * side * (TRACK_HALF + 30);
    const gy = s.y + py * side * (TRACK_HALF + 30);
    ctx.fillStyle = '#241b4d';
    ctx.beginPath(); ctx.arc(gx, gy, 15, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = side < 0 ? '#ff2e88' : '#00c2a8';
    ctx.beginPath(); ctx.arc(gx, gy, 9, 0, Math.PI * 2); ctx.fill();
  }
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(angle + Math.PI / 2);
  ctx.fillStyle = 'rgba(22,16,52,0.92)';
  roundRect(-118, -TRACK_HALF - 58, 236, 40, 12);
  ctx.fill();
  ctx.strokeStyle = '#ffb300';
  ctx.lineWidth = 3;
  ctx.stroke();
  text('★ FINISH ★', 0, -TRACK_HALF - 37, 27, '#ffd54f');
  ctx.restore();
}

function drawStall(stall) {
  ctx.save();
  ctx.translate(stall.x, stall.y);
  ctx.rotate(stall.angle);
  const w = stall.w, d = 62;
  ctx.fillStyle = 'rgba(8,5,26,0.45)';
  roundRect(-w / 2 + 6, -d / 2 + 10, w, d, 10); ctx.fill();
  // Counter with goods.
  ctx.fillStyle = '#5d4037';
  roundRect(-w / 2, -d / 2, w, d, 10); ctx.fill();
  ctx.fillStyle = '#8d6e63';
  roundRect(-w / 2 + 5, -d / 2 + 22, w - 10, d - 27, 7); ctx.fill();
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = STALL_COLOURS[(i * 3 + stall.sign.length) % STALL_COLOURS.length];
    ctx.beginPath();
    ctx.arc(-w / 2 + 16 + i * (w - 32) / 5, 8 + (i % 2) * 13, 7, 0, Math.PI * 2);
    ctx.fill();
  }
  // Striped awning.
  for (let i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? stall.colour : '#fff8e1';
    ctx.fillRect(-w / 2 - 5 + i * (w + 10) / 8, -d / 2 - 12, (w + 10) / 8, 30);
  }
  ctx.strokeStyle = 'rgba(20,12,50,0.6)';
  ctx.lineWidth = 2;
  ctx.strokeRect(-w / 2 - 5, -d / 2 - 12, w + 10, 30);
  // Sign board facing the track.
  ctx.fillStyle = '#1b1440';
  roundRect(-w / 2 + 4, -d / 2 - 34, w - 8, 22, 6); ctx.fill();
  ctx.strokeStyle = stall.colour;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.save();
  ctx.translate(0, -d / 2 - 22);
  if (Math.cos(stall.angle) < 0) ctx.rotate(Math.PI);
  text(stall.sign, 0, 0, stall.sign.length > 9 ? 13 : 16, '#ffe082');
  ctx.restore();
  // Warm bulb glow under the awning.
  const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, w * 0.75);
  glow.addColorStop(0, 'rgba(255,183,77,0.30)');
  glow.addColorStop(1, 'rgba(255,183,77,0)');
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(0, 0, w * 0.75, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawPalm(palm) {
  ctx.save();
  ctx.translate(palm.x, palm.y);
  ctx.fillStyle = 'rgba(8,5,26,0.4)';
  ctx.beginPath(); ctx.ellipse(10, 14, palm.r * 0.9, palm.r * 0.55, 0.5, 0, Math.PI * 2); ctx.fill();
  for (let i = 0; i < 8; i++) {
    const a = palm.lean + i * Math.PI / 4;
    ctx.strokeStyle = i % 2 ? '#1f7a5c' : '#27a37a';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(Math.cos(a) * palm.r * 0.62, Math.sin(a) * palm.r * 0.62,
      Math.cos(a + 0.35) * palm.r, Math.sin(a + 0.35) * palm.r);
    ctx.stroke();
  }
  ctx.fillStyle = '#6d4c41';
  ctx.beginPath(); ctx.arc(0, 0, 8, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawFerris() {
  const { x, y, r } = FERRIS;
  const spin = viewTime * 0.12;
  ctx.save();
  ctx.translate(x, y);
  const glow = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.45);
  glow.addColorStop(0, 'rgba(255,46,136,0.16)');
  glow.addColorStop(1, 'rgba(255,46,136,0)');
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(0, 0, r * 1.45, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(200,190,255,0.75)';
  ctx.lineWidth = 7;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(0, 0, r * 0.72, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < 12; i++) {
    const a = spin + i * Math.PI / 6;
    const gx = Math.cos(a) * r, gy = Math.sin(a) * r;
    ctx.strokeStyle = 'rgba(200,190,255,0.55)';
    ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(gx, gy); ctx.stroke();
    // Gondola cabin.
    ctx.fillStyle = LIGHT_COLOURS[i % LIGHT_COLOURS.length];
    roundRect(gx - 17, gy - 13, 34, 27, 9); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    roundRect(gx - 11, gy - 8, 22, 11, 4); ctx.fill();
    // Rim bulbs between cabins.
    const bx = Math.cos(a + Math.PI / 12) * r, by = Math.sin(a + Math.PI / 12) * r;
    ctx.fillStyle = (i + Math.floor(viewTime * 2)) % 2 ? '#ffd54f' : '#ff2e88';
    ctx.beginPath(); ctx.arc(bx, by, 6.5, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#ffd54f';
  ctx.beginPath(); ctx.arc(0, 0, 20, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#1b1440';
  ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.fill();
  text('GP', 0, 1, 15, '#ffd54f');
  ctx.restore();
}

function drawLightStrings() {
  for (const str of lightStrings) {
    const mx = (str.ax + str.bx) / 2, my = (str.ay + str.by) / 2;
    const sag = 26;
    ctx.strokeStyle = 'rgba(230,220,255,0.4)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(str.ax, str.ay);
    ctx.quadraticCurveTo(mx, my + sag, str.bx, str.by);
    ctx.stroke();
    for (let i = 1; i < 9; i++) {
      const t = i / 9;
      const bx = lerp(lerp(str.ax, mx, t), lerp(mx, str.bx, t), t);
      const by = lerp(lerp(str.ay, my + sag, t), lerp(my + sag, str.by, t), t);
      const twinkle = 0.75 + 0.25 * Math.sin(viewTime * 3 + str.phase + i);
      ctx.fillStyle = LIGHT_COLOURS[i % LIGHT_COLOURS.length];
      ctx.globalAlpha = twinkle;
      ctx.beginPath(); ctx.arc(bx, by + 7, 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 0.22 * twinkle;
      ctx.beginPath(); ctx.arc(bx, by + 7, 13, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

// Item icons, drawn as little vector pictograms (also used big in the HUD).
function drawItemIcon(key, x, y, size) {
  ctx.save();
  ctx.translate(x, y);
  const u = size / 40;
  ctx.scale(u, u);
  if (key === 'cabai') {
    ctx.rotate(-0.5);
    ctx.fillStyle = '#e53900';
    ctx.beginPath();
    ctx.moveTo(-6, -14);
    ctx.quadraticCurveTo(16, -8, 14, 8);
    ctx.quadraticCurveTo(12, 20, -2, 22);
    ctx.quadraticCurveTo(8, 8, 2, -2);
    ctx.quadraticCurveTo(-3, -9, -6, -14);
    ctx.fill();
    ctx.strokeStyle = '#2e7d32';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-6, -14); ctx.quadraticCurveTo(-12, -22, -4, -25); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath(); ctx.ellipse(4, 2, 3.4, 9, 0.35, 0, Math.PI * 2); ctx.fill();
  } else if (key === 'durian') {
    ctx.fillStyle = '#7a9a2e';
    ctx.beginPath(); ctx.ellipse(0, 2, 17, 19, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#9ccc3c';
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * Math.PI * 2;
      const sx = Math.cos(a) * 15, sy = 2 + Math.sin(a) * 17;
      ctx.beginPath();
      ctx.moveTo(sx - 4, sy);
      ctx.lineTo(sx + Math.cos(a) * 9, sy + Math.sin(a) * 9);
      ctx.lineTo(sx + 4, sy);
      ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = '#5d4037';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(0, -16); ctx.quadraticCurveTo(3, -24, 9, -26); ctx.stroke();
    ctx.fillStyle = 'rgba(255,248,225,0.85)';
    ctx.beginPath(); ctx.ellipse(-5, 4, 5, 10, 0.25, 0, Math.PI * 2); ctx.fill();
  } else if (key === 'esteh') {
    ctx.fillStyle = 'rgba(190,235,255,0.55)';
    ctx.beginPath();
    ctx.moveTo(-13, -16); ctx.lineTo(13, -16); ctx.lineTo(9, 20); ctx.lineTo(-9, 20);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#c65d00';
    ctx.beginPath();
    ctx.moveTo(-11.5, -8); ctx.lineTo(11.5, -8); ctx.lineTo(8.6, 18); ctx.lineTo(-8.6, 18);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    roundRect(-8, -4, 8, 8, 2); ctx.fill();
    roundRect(1, 5, 8, 8, 2); ctx.fill();
    ctx.strokeStyle = '#ff2e88';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(4, -10); ctx.lineTo(13, -27); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(-13, -16); ctx.lineTo(13, -16); ctx.lineTo(9, 20); ctx.lineTo(-9, 20);
    ctx.closePath(); ctx.stroke();
  } else if (key === 'petasan') {
    ctx.rotate(0.35);
    ctx.fillStyle = '#d81b60';
    roundRect(-9, -18, 18, 38, 5); ctx.fill();
    ctx.fillStyle = '#ffd54f';
    ctx.fillRect(-9, -6, 18, 7);
    ctx.fillRect(-9, 8, 18, 5);
    text('福', 0, -12, 13, '#fff8e1');
    ctx.strokeStyle = '#ffe082';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(0, -18); ctx.quadraticCurveTo(7, -26, 12, -24); ctx.stroke();
    ctx.fillStyle = '#ffb300';
    for (let i = 0; i < 6; i++) {
      const a = i * Math.PI / 3 + 0.4;
      ctx.beginPath();
      ctx.arc(13 + Math.cos(a) * 7, -25 + Math.sin(a) * 7, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawItemBoxes() {
  for (const box of itemBoxes) {
    if (!box.active) continue;
    const bob = Math.sin(viewTime * 3.2 + box.spin) * 5;
    ctx.save();
    ctx.translate(box.x, box.y + bob);
    ctx.fillStyle = 'rgba(8,5,26,0.4)';
    ctx.beginPath(); ctx.ellipse(0, 26 - bob, 24, 8, 0, 0, Math.PI * 2); ctx.fill();
    const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 52);
    glow.addColorStop(0, 'rgba(255,213,79,0.5)');
    glow.addColorStop(1, 'rgba(255,213,79,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(0, 0, 52, 0, Math.PI * 2); ctx.fill();
    ctx.rotate(Math.sin(box.spin) * 0.16);
    const s = 30 + Math.sin(box.spin * 2) * 2.5;
    ctx.fillStyle = '#ffb300';
    roundRect(-s, -s, s * 2, s * 2, 12); ctx.fill();
    ctx.fillStyle = '#ff8f00';
    roundRect(-s, s * 0.35, s * 2, s * 0.65, 12); ctx.fill();
    ctx.strokeStyle = '#fff8e1';
    ctx.lineWidth = 4;
    roundRect(-s, -s, s * 2, s * 2, 12); ctx.stroke();
    outlinedText('?', 0, 2, 44, '#ffffff');
    ctx.restore();
  }
}

function drawHazards() {
  for (const h of hazards) {
    ctx.save();
    ctx.translate(h.x, h.y);
    ctx.fillStyle = 'rgba(8,5,26,0.45)';
    ctx.beginPath(); ctx.ellipse(3, 12, 24, 9, 0, 0, Math.PI * 2); ctx.fill();
    drawItemIcon('durian', 0, 0, 52);
    // Stink waves so drivers read it as danger at a glance.
    ctx.strokeStyle = 'rgba(185,246,202,0.8)';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    for (const off of [-14, 0, 14]) {
      ctx.beginPath();
      ctx.moveTo(off, -26);
      ctx.quadraticCurveTo(off + 6, -36, off, -46);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawKart(kart) {
  ctx.save();
  ctx.translate(kart.x, kart.y);
  // Name plate (unrotated) so the field is readable in screenshots.
  ctx.save();
  ctx.translate(0, -46);
  ctx.fillStyle = kart.isPlayer ? 'rgba(255,46,136,0.92)' : 'rgba(18,13,46,0.78)';
  const label = kart.isPlayer ? '▼ KAMU' : kart.name;
  ctx.font = '800 15px "Segoe UI", system-ui, sans-serif';
  const w = ctx.measureText(label).width + 18;
  roundRect(-w / 2, -13, w, 26, 13); ctx.fill();
  text(label, 0, 1, 15, '#ffffff');
  ctx.restore();

  ctx.rotate(kart.angle);
  ctx.fillStyle = 'rgba(8,5,26,0.45)';
  ctx.beginPath(); ctx.ellipse(4, 8, 34, 22, 0, 0, Math.PI * 2); ctx.fill();

  // Boost flame.
  if (kart.boost > 0) {
    const flick = 1 + Math.sin(viewTime * 40 + kart.index) * 0.25;
    const flame = ctx.createLinearGradient(-26, 0, -26 - 58 * flick, 0);
    flame.addColorStop(0, '#fff8e1');
    flame.addColorStop(0.35, '#ffb300');
    flame.addColorStop(1, 'rgba(255,61,0,0)');
    ctx.fillStyle = flame;
    ctx.beginPath();
    ctx.moveTo(-24, -11);
    ctx.lineTo(-26 - 58 * flick, 0);
    ctx.lineTo(-24, 11);
    ctx.closePath(); ctx.fill();
  }

  // Wheels.
  ctx.fillStyle = '#14102e';
  for (const [wx, wy] of [[17, -19], [17, 19], [-17, -20], [-17, 20]]) {
    ctx.save();
    ctx.translate(wx, wy);
    if (wx > 0) ctx.rotate(kart.steerVis * 0.42);
    roundRect(-10, -6.5, 20, 13, 5); ctx.fill();
    ctx.fillStyle = '#eceff1';
    ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#14102e';
    ctx.restore();
  }
  // Body: nose, side pods, rear wing.
  ctx.fillStyle = kart.body;
  ctx.beginPath();
  ctx.moveTo(34, 0);
  ctx.quadraticCurveTo(30, -15, 12, -16);
  ctx.lineTo(-14, -17);
  ctx.quadraticCurveTo(-27, -16, -27, -7);
  ctx.lineTo(-27, 7);
  ctx.quadraticCurveTo(-27, 16, -14, 17);
  ctx.lineTo(12, 16);
  ctx.quadraticCurveTo(30, 15, 34, 0);
  ctx.fill();
  ctx.strokeStyle = 'rgba(16,10,44,0.55)';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.fillStyle = kart.trim;
  ctx.beginPath();
  ctx.moveTo(34, 0);
  ctx.quadraticCurveTo(28, -9, 16, -9);
  ctx.lineTo(16, 9);
  ctx.quadraticCurveTo(28, 9, 34, 0);
  ctx.fill();
  ctx.fillStyle = kart.body;
  roundRect(-34, -24, 11, 48, 5); ctx.fill();
  ctx.strokeStyle = 'rgba(16,10,44,0.55)';
  ctx.stroke();
  ctx.fillStyle = kart.trim;
  ctx.fillRect(-34, -24, 11, 7);
  ctx.fillRect(-34, 17, 11, 7);
  // Seat and driver.
  ctx.fillStyle = '#241b4d';
  ctx.beginPath(); ctx.ellipse(-6, 0, 15, 12.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = kart.trim;
  ctx.beginPath(); ctx.ellipse(-8, 0, 10, 10.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = kart.helmet;
  ctx.beginPath(); ctx.arc(-4, 0, 10, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#263238';
  ctx.beginPath(); ctx.ellipse(2.5, 0, 5.5, 7.5, 0, -Math.PI / 2, Math.PI / 2); ctx.fill();
  ctx.strokeStyle = kart.body;
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.arc(-4, 0, 10, Math.PI * 0.75, Math.PI * 1.25); ctx.stroke();
  // Racing number on the nose.
  text(String(kart.index + 1), 23, 0, 15, '#16102e');
  ctx.restore();

  // Shield bubble and drift sparks sit above the body.
  if (kart.shield > 0) {
    ctx.save();
    ctx.translate(kart.x, kart.y);
    const pulse = 1 + Math.sin(viewTime * 6) * 0.05;
    ctx.strokeStyle = 'rgba(129,212,250,0.95)';
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(0, 0, 44 * pulse, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(129,212,250,0.14)';
    ctx.beginPath(); ctx.arc(0, 0, 44 * pulse, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  if (kart.spin > 0) {
    ctx.save();
    ctx.translate(kart.x, kart.y - 34);
    for (let i = 0; i < 3; i++) {
      const a = viewTime * 7 + i * Math.PI * 2 / 3;
      text('★', Math.cos(a) * 20, Math.sin(a) * 7, 19, '#ffd54f');
    }
    ctx.restore();
  }
}

function drawParticles(dt) {
  particles = particles.filter((p) => {
    p.life -= dt;
    if (p.life <= 0) return false;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
    ctx.fillStyle = p.colour;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
    return true;
  });
}

function panel(x, y, w, h, fill = 'rgba(18,13,46,0.82)') {
  ctx.fillStyle = fill;
  roundRect(x, y, w, h, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(255,213,79,0.55)';
  ctx.lineWidth = 2.5;
  ctx.stroke();
}

function drawMinimap(x, y, w, h) {
  panel(x, y, w, h, 'rgba(18,13,46,0.78)');
  const pad = 16;
  const sx = (w - pad * 2) / (TRACK_BOUNDS.maxX - TRACK_BOUNDS.minX);
  const sy = (h - pad * 2) / (TRACK_BOUNDS.maxY - TRACK_BOUNDS.minY);
  const scale = Math.min(sx, sy);
  const ox = x + (w - (TRACK_BOUNDS.maxX - TRACK_BOUNDS.minX) * scale) / 2;
  const oy = y + (h - (TRACK_BOUNDS.maxY - TRACK_BOUNDS.minY) * scale) / 2;
  const mapX = (wx) => ox + (wx - TRACK_BOUNDS.minX) * scale;
  const mapY = (wy) => oy + (wy - TRACK_BOUNDS.minY) * scale;
  ctx.beginPath();
  samples.forEach((s, i) => { if (i === 0) ctx.moveTo(mapX(s.x), mapY(s.y)); else ctx.lineTo(mapX(s.x), mapY(s.y)); });
  ctx.closePath();
  ctx.strokeStyle = '#5e4fa3';
  ctx.lineWidth = 11;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.strokeStyle = '#cfc4ff';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  // Finish tick.
  const f = samples[0];
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(mapX(f.x) - 3, mapY(f.y) - 8, 6, 16);
  for (const kart of karts) {
    if (kart.isPlayer) continue;
    ctx.fillStyle = kart.body;
    ctx.beginPath(); ctx.arc(mapX(kart.x), mapY(kart.y), 5.5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  const p = karts[0];
  ctx.fillStyle = '#ff2e88';
  ctx.beginPath(); ctx.arc(mapX(p.x), mapY(p.y), 8.5, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.stroke();
}

function drawHUD() {
  const player = karts[0];
  // Lap counter, top-left, big enough to read as a thumbnail.
  panel(18, 16, 252, 96);
  text('LAP', 44, 44, 26, '#ffd54f', 'left');
  outlinedText(`${player.lap}/${TOTAL_LAPS}`, 150, 66, 64, '#ffffff');
  text(`TIME ${fmtTime(race.time)}`, 44, 96, 19, '#b9f6ca', 'left', 700);
  // Position, top-right.
  panel(VIEW_W - 270, 16, 252, 96);
  text('POS', VIEW_W - 244, 44, 26, '#ffd54f', 'left');
  outlinedText(`${player.rank}/${KART_COUNT}`, VIEW_W - 128, 66, 64, player.rank === 1 ? '#ffd54f' : '#ffffff');
  const leader = karts.find((k) => k.rank === 1);
  text(player.rank === 1 ? 'YOU LEAD!' : `LEADER ${leader ? leader.name : ''}`, VIEW_W - 244, 96, 19, '#b9f6ca', 'left', 700);

  drawMinimap(VIEW_W - 252, VIEW_H - 196, 234, 178);

  // Speedometer, bottom-left: a simple arc gauge plus the number.
  panel(18, VIEW_H - 150, 218, 132);
  const kmh = Math.round(Math.abs(player.speed) * 0.32);
  const ratio = clamp(Math.abs(player.speed) / 610, 0, 1);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 13;
  ctx.beginPath(); ctx.arc(86, VIEW_H - 62, 52, Math.PI * 0.85, Math.PI * 2.15); ctx.stroke();
  ctx.strokeStyle = player.boost > 0 ? '#ff6d00' : '#00e5c7';
  ctx.beginPath(); ctx.arc(86, VIEW_H - 62, 52, Math.PI * 0.85, Math.PI * (0.85 + 1.3 * ratio)); ctx.stroke();
  outlinedText(String(kmh), 86, VIEW_H - 66, 42, '#ffffff');
  text('km/h', 86, VIEW_H - 34, 16, '#cfc4ff');
  if (player.drifting) {
    text(player.driftCharge > 1.1 ? 'DRIFT BOOST READY!' : 'DRIFTING…', 160, VIEW_H - 120, 17,
      player.driftCharge > 1.1 ? '#ffb300' : '#cfc4ff', 'left');
  } else if (player.boost > 0) {
    text('BOOST!', 160, VIEW_H - 120, 20, '#ff9100', 'left');
  } else if (player.offTrack) {
    text('OFF TRACK', 160, VIEW_H - 120, 17, '#ff8a80', 'left');
  }

  // Item slot, bottom-centre, with the held item drawn large.
  const slotX = VIEW_W / 2 - 92, slotY = VIEW_H - 142;
  panel(slotX, slotY, 184, 124, player.item ? 'rgba(46,26,8,0.88)' : 'rgba(18,13,46,0.72)');
  if (player.item) {
    const pulse = 1 + Math.sin(viewTime * 5) * 0.05;
    drawItemIcon(player.item, VIEW_W / 2, slotY + 46, 74 * pulse);
    text(ITEMS[player.item].name, VIEW_W / 2, slotY + 96, 19, '#ffd54f');
    text('E / CLICK', VIEW_W / 2, slotY + 115, 13, '#ffffff', 'center', 700);
  } else {
    outlinedText('?', VIEW_W / 2, slotY + 44, 52, 'rgba(255,255,255,0.4)');
    text('NO ITEM', VIEW_W / 2, slotY + 96, 18, 'rgba(255,255,255,0.65)');
    text('grab a ? box', VIEW_W / 2, slotY + 115, 13, 'rgba(255,255,255,0.5)', 'center', 700);
  }

  // Live standings strip, left edge under the lap panel.
  const sorted = [...karts].sort((a, b) => a.rank - b.rank);
  panel(18, 124, 196, 30 + KART_COUNT * 25);
  text('STANDINGS', 34, 142, 16, '#ffd54f', 'left');
  sorted.forEach((kart, i) => {
    const y = 168 + i * 25;
    ctx.fillStyle = kart.body;
    ctx.beginPath(); ctx.arc(42, y, 8, 0, Math.PI * 2); ctx.fill();
    text(`${i + 1}. ${kart.name}`, 58, y, 17, kart.isPlayer ? '#ff8fbe' : '#ece7ff', 'left', kart.isPlayer ? 900 : 700);
    if (kart.finished) text('FIN', 196, y, 13, '#b9f6ca', 'right', 800);
  });

  if (race.bannerTimer > 0 && race.banner) {
    const scale = 1 + Math.max(0, race.bannerTimer - 1.55) * 0.8;
    ctx.save();
    ctx.translate(VIEW_W / 2, 150);
    ctx.scale(scale, scale);
    outlinedText(race.banner, 0, 0, 76, '#ffd54f');
    ctx.restore();
  }
  if (race.paused) {
    ctx.fillStyle = 'rgba(10,7,32,0.6)';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);
    outlinedText('PAUSED', VIEW_W / 2, VIEW_H / 2 - 20, 72, '#ffffff');
    text('P to resume · R to restart', VIEW_W / 2, VIEW_H / 2 + 42, 24, '#cfc4ff');
  }
}

function drawCountdown() {
  const shown = Math.ceil(race.countdown);
  const label = shown <= 0 ? 'GO!' : String(shown);
  const frac = race.countdown - Math.floor(race.countdown);
  const scale = 1 + (1 - frac) * 0.35;
  ctx.save();
  ctx.translate(VIEW_W / 2, 196);
  ctx.scale(scale, scale);
  outlinedText(label, 0, 0, 170, shown <= 0 ? '#69f0ae' : '#ffd54f');
  ctx.restore();
  ctx.fillStyle = 'rgba(18,13,46,0.85)';
  roundRect(VIEW_W / 2 - 330, 288, 660, 42, 21); ctx.fill();
  text('8 KARTS · 3 LAPS · FIRST ACROSS THE LINE WINS', VIEW_W / 2, 310, 24, '#ffffff');
}

function drawTitle() {
  ctx.fillStyle = 'rgba(12,8,38,0.42)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  // Festoon bulbs across the top of the title.
  for (let i = 0; i < 26; i++) {
    const x = 30 + i * (VIEW_W - 60) / 25;
    const y = 42 + Math.sin(i * 0.9) * 13;
    ctx.fillStyle = LIGHT_COLOURS[i % LIGHT_COLOURS.length];
    ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 0.25;
    ctx.beginPath(); ctx.arc(x, y, 19, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }
  outlinedText('PASAR MALAM', VIEW_W / 2, 168, 118, '#ffd54f');
  outlinedText('GP', VIEW_W / 2, 272, 118, '#ff2e88');
  text('Kart racing through a Southeast Asian night market — sate stalls,', VIEW_W / 2, 356, 27, '#ffffff');
  text('es teh, a lit ferris wheel and seven hungry rivals.', VIEW_W / 2, 392, 27, '#ffffff');
  panel(VIEW_W / 2 - 400, 428, 800, 128);
  text('↑ / W  accelerate      ↓ / S  brake      ← → / A D  steer', VIEW_W / 2, 458, 24, '#ece7ff');
  text('SHIFT / SPACE  drift (release for boost)      E / CLICK  use item', VIEW_W / 2, 494, 24, '#ece7ff');
  text('Grab ? boxes:  CABAI BOOST · DURIAN DROP · ES TEH SHIELD · PETASAN', VIEW_W / 2, 530, 21, '#ffd54f');
  const pulse = 1 + Math.sin(viewTime * 4) * 0.04;
  ctx.save();
  ctx.translate(VIEW_W / 2, 622);
  ctx.scale(pulse, pulse);
  ctx.fillStyle = '#ff2e88';
  roundRect(-230, -36, 460, 72, 36); ctx.fill();
  ctx.strokeStyle = '#ffd54f';
  ctx.lineWidth = 4;
  ctx.stroke();
  text('▶  START RACE  (ENTER)', 0, 2, 32, '#ffffff');
  ctx.restore();
}

function drawResults() {
  const player = karts[0];
  const won = player.rank === 1;
  ctx.fillStyle = 'rgba(12,8,38,0.52)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  outlinedText(won ? '🏆 JUARA 1!' : `FINISHED ${player.rank} / ${KART_COUNT}`,
    VIEW_W / 2, 92, 84, won ? '#ffd54f' : '#ffffff');
  text(won ? 'You crossed the line first — the night market is yours!'
    : `${race.results[0].kart.name} took the win. One more race?`,
    VIEW_W / 2, 150, 26, '#ece7ff');
  const tableX = VIEW_W / 2 - 330, tableY = 188;
  panel(tableX, tableY, 660, 64 + KART_COUNT * 44);
  text('POS', tableX + 56, tableY + 32, 19, '#ffd54f');
  text('RACER', tableX + 150, tableY + 32, 19, '#ffd54f', 'left');
  text('TIME', tableX + 470, tableY + 32, 19, '#ffd54f');
  text('BEST LAP', tableX + 585, tableY + 32, 19, '#ffd54f');
  race.results.forEach((row, i) => {
    const y = tableY + 76 + i * 44;
    if (row.kart.isPlayer) {
      ctx.fillStyle = 'rgba(255,46,136,0.30)';
      roundRect(tableX + 14, y - 20, 632, 40, 12); ctx.fill();
    }
    outlinedText(String(i + 1), tableX + 56, y, 32, i === 0 ? '#ffd54f' : '#ffffff');
    ctx.fillStyle = row.kart.body;
    ctx.beginPath(); ctx.arc(tableX + 118, y, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke();
    text(row.kart.name, tableX + 144, y, 25, row.kart.isPlayer ? '#ff8fbe' : '#ffffff', 'left', 800);
    text(fmtTime(row.time), tableX + 470, y, 24, '#b9f6ca');
    text(fmtTime(row.kart.bestLap), tableX + 585, y, 21, '#cfc4ff');
  });
  const btnY = tableY + 64 + KART_COUNT * 44 + 52;
  ctx.fillStyle = '#00c2a8';
  roundRect(VIEW_W / 2 - 220, btnY - 34, 440, 68, 34); ctx.fill();
  ctx.strokeStyle = '#ffd54f';
  ctx.lineWidth = 4;
  ctx.stroke();
  text('↻  RACE AGAIN  (ENTER)', VIEW_W / 2, btnY + 2, 30, '#ffffff');
  // Confetti rain on a win.
  for (const c of confetti) {
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.rot);
    ctx.fillStyle = c.colour;
    ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
    ctx.restore();
  }
}

function updateConfetti(dt) {
  for (const c of confetti) {
    c.x += c.vx * dt;
    c.y += c.vy * dt;
    c.rot += c.vr * dt;
    if (c.y > VIEW_H + 24) { c.y = -24; c.x = randRange(0, VIEW_W); }
  }
}

function render(dt) {
  const player = karts[0];
  // Camera follows the player with a look-ahead along the heading; on the
  // title screen it frames the start grid and the market straight.
  let targetX, targetY, targetZoom = 1.0;
  if (race.phase === 'title') {
    const grid = pointAt(-26, 0);
    targetX = grid.x + 130;
    targetY = grid.y - 120;
    targetZoom = 0.8;
  } else if (SHOT === 'start') {
    const grid = pointAt(-24, 0);
    targetX = grid.x + 150;
    targetY = grid.y - 70;
    targetZoom = 0.94;
  } else if (SHOT === 'finish') {
    targetX = player.x + 275;
    targetY = player.y - 30;
  } else {
    targetX = player.x + Math.cos(player.angle) * 92;
    targetY = player.y + Math.sin(player.angle) * 92;
  }
  if (SHOT || SIM) {
    cam.x = targetX; cam.y = targetY; cam.zoom = targetZoom;
  } else {
    cam.x = lerp(cam.x, targetX, 1 - Math.exp(-4.2 * dt));
    cam.y = lerp(cam.y, targetY, 1 - Math.exp(-4.2 * dt));
    cam.zoom = lerp(cam.zoom, targetZoom, 1 - Math.exp(-2.4 * dt));
  }
  const shakeX = race.shake ? randRange(-race.shake, race.shake) : 0;
  const shakeY = race.shake ? randRange(-race.shake, race.shake) : 0;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#14102e';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.translate(VIEW_W / 2 + shakeX, VIEW_H / 2 + shakeY);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-cam.x, -cam.y);

  drawGround();
  drawFerris();
  for (const palm of palms) drawPalm(palm);
  drawTrack();
  for (const stall of stalls) drawStall(stall);
  drawLightStrings();
  drawHazards();
  drawItemBoxes();
  const drawOrder = [...karts].sort((a, b) => a.y - b.y);
  for (const kart of drawOrder) drawKart(kart);
  drawParticles(dt);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Vignette to seat the HUD.
  const vig = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.52, VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.98);
  vig.addColorStop(0, 'rgba(8,5,26,0)');
  vig.addColorStop(1, 'rgba(8,5,26,0.42)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);

  if (race.phase === 'title') drawTitle();
  else {
    drawHUD();
    if (race.phase === 'countdown') drawCountdown();
    if (race.phase === 'finished') drawResults();
  }
}

// ------------------------------------------------- screenshot states -------
// ?shot=... builds a real race state (same physics objects, same renderer)
// and holds it still, so screenshots are honest renders of the game.
function placeKart(kart, totalProgress, lateral, speed) {
  const p = pointAt(totalProgress, lateral);
  kart.x = p.x; kart.y = p.y; kart.angle = p.angle;
  kart.vx = Math.cos(p.angle) * speed;
  kart.vy = Math.sin(p.angle) * speed;
  kart.speed = speed;
  kart.progress = totalProgress;
  kart.sampleIndex = ((Math.round(totalProgress) % TRACK_N) + TRACK_N) % TRACK_N;
  kart.lap = clamp(Math.floor(totalProgress / TRACK_N) + 1, 1, TOTAL_LAPS);
}

function setupShot(name) {
  resetRace(false);
  viewTime = 2.35;
  const player = karts[0];
  if (name === 'start') {
    race.phase = 'countdown';
    race.countdown = 2.62; // the big "3" over the grid
    race.countShown = 3;
    player.item = null;
  } else if (name === 'midrace') {
    // Lap 2 on the market straight, boost lit, rivals either side, a row of
    // item boxes ahead and the chequered finish line in the same frame.
    race.phase = 'racing';
    race.time = 41.6;
    placeKart(player, TRACK_N * 2 - 42, -16, 486);
    player.boost = 1.4;
    player.item = 'cabai';
    placeKart(karts[1], TRACK_N * 2 - 27, 34, 452);
    placeKart(karts[2], TRACK_N * 2 - 19, -40, 461);
    placeKart(karts[3], TRACK_N * 2 - 58, 38, 470);
    placeKart(karts[4], TRACK_N * 2 - 65, -52, 455);
    placeKart(karts[5], TRACK_N * 2 - 84, 8, 448);
    placeKart(karts[6], TRACK_N * 2 - 100, -34, 440);
    placeKart(karts[7], TRACK_N * 2 - 114, 44, 433);
    karts[3].item = 'petasan';
    itemBoxes = [-24, -24, -24, 30, 30].map((prog, i) => {
      const lateral = [-48, 2, 52, -30, 30][i];
      const p = pointAt(prog, lateral);
      return { x: p.x, y: p.y, progress: prog, lateral, active: true, respawn: 0, spin: i * 1.3 };
    });
    hazards = [];
    showBanner('LAP 2', 1.7);
    for (let i = 0; i < 26; i++) {
      particles.push({
        x: player.x - Math.cos(player.angle) * randRange(28, 96) + randRange(-13, 13),
        y: player.y - Math.sin(player.angle) * randRange(28, 96) + randRange(-13, 13),
        vx: 0, vy: 0, life: 0.3, maxLife: 0.32,
        colour: pick(['#ff6d00', '#ffb300', '#ff3d00']), size: randRange(4, 9),
      });
    }
  } else if (name === 'item') {
    // Mid S-curve: chilli boost burning, a durian already dropped behind, a
    // rival spinning on it and an es teh shield waiting in the slot.
    race.phase = 'racing';
    race.time = 58.3;
    const base = TRACK_N + 288;
    placeKart(player, base, -10, 512);
    player.boost = 1.8;
    player.item = 'esteh';
    player.drifting = true;
    player.driftCharge = 1.35;
    player.steerVis = 0.8;
    placeKart(karts[1], base + 17, 36, 458);
    placeKart(karts[2], base - 17, 44, 120);
    karts[2].spin = 0.9;
    karts[2].angle += 0.9;
    placeKart(karts[3], base - 34, 30, 446);
    placeKart(karts[4], base + 44, -26, 452);
    placeKart(karts[5], base - 58, -6, 438);
    placeKart(karts[6], base + 78, 18, 441);
    placeKart(karts[7], base - 88, 42, 429);
    const drop = pointAt(base - 8, 38);
    hazards = [{ x: drop.x, y: drop.y, owner: 0, age: 0.4, spin: 1 }];
    const row = [base + 30, base + 30, base + 30].map((prog, i) => {
      const lateral = [-48, 0, 48][i];
      const p = pointAt(prog, lateral);
      return { x: p.x, y: p.y, progress: prog, lateral, active: true, respawn: 0, spin: i * 2.1 };
    });
    itemBoxes = row;
    for (let i = 0; i < 30; i++) {
      particles.push({
        x: player.x - Math.cos(player.angle) * randRange(28, 118) + randRange(-15, 15),
        y: player.y - Math.sin(player.angle) * randRange(28, 118) + randRange(-15, 15),
        vx: 0, vy: 0, life: 0.3, maxLife: 0.32,
        colour: pick(['#ff6d00', '#ffb300', '#ff3d00', '#40c4ff']), size: randRange(4, 10),
      });
    }
  } else if (name === 'finish') {
    // Across the line first: confetti, JUARA 1 banner and the full table,
    // with the chequered band and the chasing pack still in frame.
    race.phase = 'racing';
    race.time = 86.4;
    placeKart(player, TOTAL_LAPS * TRACK_N + 10, -8, 474);
    player.boost = 0.9;
    const gaps = [1.8, 3.4, 5.1, 6.9, 8.6, 10.4, 12.2];
    for (let i = 1; i < KART_COUNT; i++) {
      placeKart(karts[i], TOTAL_LAPS * TRACK_N - 12 - i * 13, (i % 2 ? 40 : -42), 440 - i * 6);
      karts[i].finished = true;
      karts[i].finishTime = race.time + gaps[i - 1];
      karts[i].bestLap = 27.4 + i * 0.55;
    }
    player.finished = true;
    player.finishTime = race.time;
    player.bestLap = 26.8;
    race.phase = 'finished';
    race.results = [...karts]
      .sort((a, b) => a.finishTime - b.finishTime)
      .map((kart) => ({ kart, time: kart.finishTime }));
    updateRanks();
    confetti = [];
    for (let i = 0; i < 170; i++) {
      confetti.push({
        x: randRange(0, VIEW_W), y: randRange(-30, VIEW_H * 0.85),
        vx: randRange(-30, 30), vy: randRange(90, 220),
        rot: rand() * Math.PI, vr: randRange(-4, 4),
        colour: pick(LIGHT_COLOURS.concat(['#ffffff', '#ffd54f'])),
        w: randRange(5, 10), h: randRange(8, 15),
      });
    }
    itemBoxes = itemBoxes.filter((b) => Math.abs(b.progress - 46) < 1);
  }
  updateRanks();
}

// ------------------------------------------------------------ simulation ---
// ?sim=fast|slow puts the player kart on autopilot and steps a whole race
// synchronously — used to verify a full race and a non-winning result.
function runSimulation(mode) {
  resetRace(false);
  race.phase = 'racing';
  race.time = 0;
  karts[0].skill = mode === 'slow' ? 0.84 : 1.03;
  karts[0].lane = 0;
  const dt = 1 / 30;
  let steps = 0;
  while (race.phase === 'racing' && steps < 30 * 300) {
    stepRace(dt);
    steps++;
  }
  const player = karts[0];
  const result = {
    mode, phase: race.phase, steps,
    raceTime: Number(race.time.toFixed(1)),
    playerRank: player.rank,
    playerLap: player.lap,
    playerFinished: player.finished,
    results: race.results ? race.results.map((r) => `${r.kart.name}:${r.time.toFixed(1)}`) : [],
  };
  window.__simResult = result;
  document.title = `SIM ${JSON.stringify(result)}`;
  announce(`Simulation ${mode}: rank ${player.rank}, time ${fmtTime(race.time)}`);
  return result;
}

// ----------------------------------------------------------------- loop ----
canvas.width = VIEW_W;
canvas.height = VIEW_H;
resetRace(false);
if (SHOT) setupShot(SHOT);
else if (SIM) runSimulation(SIM);
else announce('Pasar Malam GP. Press Enter or click to race.');

let lastNow = performance.now();
function frame(now) {
  const dt = clamp((now - lastNow) / 1000, 0, 0.05);
  lastNow = now;
  if (!SHOT) {
    viewTime += dt;
    if (race.phase !== 'title') stepRace(dt);
    if (race.phase === 'finished') updateConfetti(dt);
  }
  render(SHOT ? 0 : dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
