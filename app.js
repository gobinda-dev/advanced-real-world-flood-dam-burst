const canvas = document.getElementById("scene");
const gl = canvas.getContext("webgl", { antialias: true, alpha: false });
const rainLayer = document.getElementById("rainLayer");
const rain2d = rainLayer.getContext("2d");
const chart = document.getElementById("chart");
const convergenceChart = document.getElementById("convergenceChart");
const stencilCanvas = document.getElementById("stencil");
const c2d = chart.getContext("2d");
const conv2d = convergenceChart.getContext("2d");
const stencil2d = stencilCanvas.getContext("2d");

const N = 74;
const worldSize = 120;
const dx = worldSize / (N - 1);
const gravity = 9.81;
let elevation = new Float32Array(N * N);
let water = new Float32Array(N * N);
let velocity = new Float32Array(N * N);
let duration = new Float32Array(N * N);
let roughField = new Float32Array(N * N);
let drainField = new Float32Array(N * N);
let absorbField = new Float32Array(N * N);
let risk = new Float32Array(N * N);
let residualField = new Float32Array(N * N);
let selectionField = new Float32Array(N * N);
let history = [];
let convergenceHistory = [];
let simTime = 0;
let running = true;
let damOpen = false;
let breachRamp = 0;
let teacherMode = false;
let lastFrameUpdate = 0;
let localizedRain = { x: 0.33, y: 0.42, radius: 0.22, boost: 1.0 };
let selectedCell = { x: 42, y: 48 };
let damSource = { x: 17, y: 27, volume: 1.0, radius: 8, placementMode: false, label: "Upstream source" };
let rainParticles = [];
let audio = {
  enabled: false,
  ctx: null,
  rainGain: null,
  rainSource: null,
  rainFilter: null
};
let solverStats = {
  iterations: 0,
  residual: 0,
  avgError: 0,
  converged: true,
  cfl: 0,
  volumeBefore: 0,
  volumeAfter: 0,
  volumeDelta: 0
};
let selectedComputation = null;
let overlays = { grid: true, water: true, risk: true, residual: true };
let liveWeather = {
  city: "Bengaluru",
  rainfall: 0,
  precipitation: 0,
  probability: 0,
  temperature: 0,
  wind: 0,
  time: "",
  source: "Open-Meteo"
};

const controls = {
  rainfall: document.getElementById("rainfall"),
  breach: document.getElementById("breach"),
  roughness: document.getElementById("roughness"),
  drainage: document.getElementById("drainage"),
  absorption: document.getElementById("absorption"),
  speed: document.getElementById("speed"),
  tolerance: document.getElementById("tolerance"),
  maxIter: document.getElementById("maxIter"),
  cellX: document.getElementById("cellX"),
  cellY: document.getElementById("cellY"),
  matrixSize: document.getElementById("matrixSize"),
  weatherCity: document.getElementById("weatherCity"),
  rainSource: document.getElementById("rainSource"),
  incidentScenario: document.getElementById("incidentScenario"),
  damX: document.getElementById("damX"),
  damY: document.getElementById("damY"),
  reservoirVolume: document.getElementById("reservoirVolume")
};

const outputs = {
  rainOut: document.getElementById("rainOut"),
  breachOut: document.getElementById("breachOut"),
  roughOut: document.getElementById("roughOut"),
  drainOut: document.getElementById("drainOut"),
  absorbOut: document.getElementById("absorbOut"),
  speedOut: document.getElementById("speedOut"),
  tolOut: document.getElementById("tolOut"),
  iterOut: document.getElementById("iterOut"),
  cellXOut: document.getElementById("cellXOut"),
  cellYOut: document.getElementById("cellYOut"),
  matrixSizeOut: document.getElementById("matrixSizeOut"),
  selectedCellLabel: document.getElementById("selectedCellLabel"),
  simClock: document.getElementById("simClock"),
  floodArea: document.getElementById("floodArea"),
  peakDepth: document.getElementById("peakDepth"),
  peakVelocity: document.getElementById("peakVelocity"),
  population: document.getElementById("population"),
  solverIterations: document.getElementById("solverIterations"),
  residualError: document.getElementById("residualError"),
  riskCells: document.getElementById("riskCells"),
  waterVolume: document.getElementById("waterVolume"),
  matrixReadout: document.getElementById("matrixReadout"),
  walkthrough: document.getElementById("walkthrough"),
  teacherNarration: document.getElementById("teacherNarration"),
  equationPanel: document.getElementById("equationPanel"),
  terrainStatus: document.getElementById("terrainStatus"),
  weatherStatus: document.getElementById("weatherStatus"),
  weatherReadout: document.getElementById("weatherReadout"),
  incidentImpact: document.getElementById("incidentImpact"),
  damStatus: document.getElementById("damStatus"),
  damXOut: document.getElementById("damXOut"),
  damYOut: document.getElementById("damYOut"),
  reservoirOut: document.getElementById("reservoirOut"),
  damReadout: document.getElementById("damReadout")
};

function idx(x, y) { return y * N + x; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function fmt(v, n = 3) { return Number.isFinite(v) ? v.toFixed(n) : "0.000"; }
function sumArray(arr) {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s;
}
function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
function noise(x, y) {
  return Math.sin(x * 2.1 + Math.cos(y * 1.7) * 1.4) +
    0.5 * Math.sin(x * 5.7 + y * 3.9) +
    0.25 * Math.sin(x * 13.1 - y * 9.2);
}

function initializeFields() {
  water.fill(0);
  velocity.fill(0);
  duration.fill(0);
  risk.fill(0);
  residualField.fill(0);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / (N - 1);
      const v = y / (N - 1);
      roughField[idx(x, y)] = 0.035 + 0.022 * noise(u * 2.5, v * 2.5);
      drainField[idx(x, y)] = v > 0.54 && v < 0.9 ? 0.65 : 0.28;
      absorbField[idx(x, y)] = v > 0.58 && v < 0.86 ? 0.18 : 0.38;
    }
  }
  for (let y = 24; y < 31; y++) for (let x = 4; x < 18; x++) water[idx(x, y)] = 1.2;
}

function generateTerrain(kind = "procedural") {
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / (N - 1);
      const v = y / (N - 1);
      let z = 42;
      if (kind === "virtual" || kind === "procedural") {
        const river = Math.abs(v - (0.58 + 0.07 * Math.sin(u * 9)));
        const valley = -18 * Math.exp(-river * river * 120);
        const hills = 26 * Math.exp(-((u - 0.18) ** 2 + (v - 0.22) ** 2) * 12)
          + 19 * Math.exp(-((u - 0.78) ** 2 + (v - 0.28) ** 2) * 18)
          + 16 * Math.exp(-((u - 0.68) ** 2 + (v - 0.78) ** 2) * 10);
        const roadCut = Math.exp(-Math.abs(u - 0.48) * 38) * 1.6 + Math.exp(-Math.abs(v - 0.71) * 45) * 1.1;
        const urbanPads = ((Math.floor(u * 12) % 3 === 0) && v > 0.56 && v < 0.86) ? 1.8 : 0;
        z = 38 + 22 * (0.95 - v) + hills + valley - roadCut + urbanPads + noise(u * 4, v * 4) * 2.9;
      } else if (kind === "bengaluru") {
        const centralRidge = 15 * Math.exp(-((u - 0.44) ** 2 + (v - 0.38) ** 2) * 9);
        const eastLakeChain = -14 * Math.exp(-((u - 0.67) ** 2 + (v - 0.58) ** 2) * 55)
          - 11 * Math.exp(-((u - 0.73) ** 2 + (v - 0.70) ** 2) * 48);
        const valleyDrain = -16 * Math.exp(-Math.abs(v - (0.58 + 0.08 * Math.sin(u * 8))) * 16);
        const urbanPlateaus = ((Math.floor(u * 14) % 4 === 0 || Math.floor(v * 15) % 5 === 0) && v > 0.34) ? 1.5 : 0;
        z = 54 + 13 * (0.55 - v) + centralRidge + eastLakeChain + valleyDrain + urbanPlateaus + noise(u * 7, v * 7) * 1.5;
      } else if (kind === "mumbai") {
        const coast = -20 * Math.exp(-u * 8);
        const islandRidge = 18 * Math.exp(-((u - 0.45) ** 2 + (v - 0.46) ** 2) * 18);
        z = 34 + coast + islandRidge + 5 * (0.5 - v) + noise(u * 8, v * 8) * 1.0;
      } else if (kind === "chennai") {
        const coast = -18 * Math.exp(-(1 - u) * 7);
        const river = -13 * Math.exp(-Math.abs(v - (0.54 + 0.05 * Math.sin(u * 10))) * 20);
        z = 37 + coast + river + 5 * (0.45 - v) + noise(u * 6, v * 6) * 0.8;
      } else if (kind === "delhi") {
        const ridge = 16 * Math.exp(-((u - 0.36) ** 2 + (v - 0.55) ** 2) * 16);
        const floodplain = -16 * Math.exp(-Math.abs(u - 0.72) * 13);
        z = 47 + ridge + floodplain + 7 * (0.52 - v) + noise(u * 6, v * 6) * 1.1;
      } else if (kind === "kathmandu") {
        const bowl = -22 * Math.exp(-((u - 0.5) ** 2 + (v - 0.52) ** 2) * 8);
        const rim = 30 * Math.pow(Math.hypot(u - 0.5, v - 0.52), 1.4);
        z = 50 + bowl + rim + noise(u * 8, v * 8) * 1.4;
      } else if (kind === "flat") {
        z = 42 + noise(u * 9, v * 9) * 0.16;
      } else if (kind === "hill") {
        z = 31 + 37 * Math.exp(-((u - 0.5) ** 2 + (v - 0.48) ** 2) * 18) + 4 * (1 - v);
      } else if (kind === "basin") {
        z = 62 - 34 * Math.exp(-((u - 0.52) ** 2 + (v - 0.56) ** 2) * 13) + 9 * Math.hypot(u - 0.52, v - 0.56);
      } else if (kind === "river") {
        const channel = Math.abs(v - (0.62 + 0.08 * Math.sin(u * 8)));
        z = 58 + 16 * (0.75 - v) - 25 * Math.exp(-channel * channel * 150) + noise(u * 5, v * 5) * 1.1;
      } else if (kind === "dam") {
        const channel = Math.abs(v - (0.52 + 0.08 * Math.sin(u * 7)));
        z = 60 + 24 * (0.95 - v) - 22 * Math.exp(-channel * channel * 150) + noise(u * 4, v * 4) * 1.4;
        if (x > 15 && x < 20 && y > 21 && y < 34) z += 16;
      }
      elevation[idx(x, y)] = z;
    }
  }
  initializeFields();
  updatePositionBuffer();
  outputs.terrainStatus.textContent = kind === "virtual" || kind === "procedural" ? "Virtual teaching terrain" : `${kind} terrain preset`;
}

if (!gl) {
  document.querySelector(".stage").innerHTML = "<p class='viewport-hud top-left'>WebGL is required for the 3D simulator.</p>";
  throw new Error("WebGL unavailable");
}

const vert = `
attribute vec3 aPosition;
attribute float aWater;
attribute float aRisk;
attribute float aResidual;
attribute float aSelect;
uniform mat4 uMvp;
uniform float uWaterScale;
uniform float uShowWater;
varying float vHeight;
varying float vWater;
varying float vRisk;
varying float vResidual;
varying float vSelect;
varying vec3 vWorld;
void main() {
  vec3 pos = aPosition;
  pos.y += aWater * uWaterScale * uShowWater;
  vHeight = aPosition.y;
  vWater = aWater * uShowWater;
  vRisk = aRisk;
  vResidual = aResidual;
  vSelect = aSelect;
  vWorld = pos;
  gl_Position = uMvp * vec4(pos, 1.0);
}`;

const frag = `
precision mediump float;
varying float vHeight;
varying float vWater;
varying float vRisk;
varying float vResidual;
varying float vSelect;
varying vec3 vWorld;
uniform float uTime;
uniform float uShowGrid;
uniform float uShowRisk;
uniform float uShowResidual;
void main() {
  vec3 low = vec3(0.12, 0.38, 0.24);
  vec3 mid = vec3(0.44, 0.48, 0.25);
  vec3 high = vec3(0.70, 0.72, 0.66);
  float h = clamp((vHeight - 25.0) / 58.0, 0.0, 1.0);
  vec3 terrain = mix(low, mid, smoothstep(0.16, 0.55, h));
  terrain = mix(terrain, high, smoothstep(0.62, 1.0, h));
  vec3 riskColor = mix(vec3(0.25, 0.85, 0.54), vec3(1.0, 0.86, 0.26), smoothstep(0.12, 0.32, vRisk));
  riskColor = mix(riskColor, vec3(1.0, 0.48, 0.16), smoothstep(0.36, 0.62, vRisk));
  riskColor = mix(riskColor, vec3(1.0, 0.06, 0.16), smoothstep(0.66, 1.0, vRisk));
  terrain = mix(terrain, riskColor, clamp(vRisk * 0.42 * uShowRisk, 0.0, 0.42));
  terrain = mix(terrain, vec3(0.94, 0.16, 1.0), clamp(vResidual * 1.6 * uShowResidual, 0.0, 0.45));
  float shimmer = 0.5 + 0.5 * sin(vWorld.x * 0.8 + vWorld.z * 1.3 + uTime * 4.0);
  vec3 waterColor = mix(vec3(0.02, 0.32, 0.52), vec3(0.24, 0.82, 1.0), shimmer * 0.45);
  float waterAlpha = smoothstep(0.018, 0.26, vWater);
  vec3 color = mix(terrain, waterColor, waterAlpha * 0.72);
  float grid = step(0.965, max(abs(sin(vWorld.x * 3.14159 / 4.0)), abs(sin(vWorld.z * 3.14159 / 4.0)))) * uShowGrid;
  color += grid * vec3(0.06, 0.16, 0.18);
  color = mix(color, vec3(0.1, 0.92, 1.0), step(0.45, vSelect) * 0.72);
  color = mix(color, vec3(1.0, 1.0, 1.0), step(1.45, vSelect) * 0.72);
  gl_FragColor = vec4(color, 1.0);
}`;

function compile(type, source) {
  const s = gl.createShader(type);
  gl.shaderSource(s, source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, vert));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, frag));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
gl.useProgram(program);

let positions = new Float32Array(N * N * 3);
let waterAttrib = new Float32Array(N * N);
let riskAttrib = new Float32Array(N * N);
let residualAttrib = new Float32Array(N * N);
let selectAttrib = new Float32Array(N * N);
let indices = new Uint16Array((N - 1) * (N - 1) * 6);

for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const k = idx(x, y);
    positions[k * 3] = (x / (N - 1) - 0.5) * worldSize;
    positions[k * 3 + 2] = (y / (N - 1) - 0.5) * worldSize;
  }
}
let p = 0;
for (let y = 0; y < N - 1; y++) {
  for (let x = 0; x < N - 1; x++) {
    const a = idx(x, y), b = idx(x + 1, y), c = idx(x, y + 1), d = idx(x + 1, y + 1);
    indices[p++] = a; indices[p++] = c; indices[p++] = b;
    indices[p++] = b; indices[p++] = c; indices[p++] = d;
  }
}

function bufferAttrib(name, data, size, dynamic = false) {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, name);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  return { buffer, loc, size };
}

const posBuffer = bufferAttrib("aPosition", positions, 3, true);
const waterBuffer = bufferAttrib("aWater", waterAttrib, 1, true);
const riskBuffer = bufferAttrib("aRisk", riskAttrib, 1, true);
const residualBuffer = bufferAttrib("aResidual", residualAttrib, 1, true);
const selectBuffer = bufferAttrib("aSelect", selectAttrib, 1, true);
const indexBuffer = gl.createBuffer();
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

const uMvp = gl.getUniformLocation(program, "uMvp");
const uTime = gl.getUniformLocation(program, "uTime");
const uWaterScale = gl.getUniformLocation(program, "uWaterScale");
const uShowGrid = gl.getUniformLocation(program, "uShowGrid");
const uShowWater = gl.getUniformLocation(program, "uShowWater");
const uShowRisk = gl.getUniformLocation(program, "uShowRisk");
const uShowResidual = gl.getUniformLocation(program, "uShowResidual");

function updatePositionBuffer() {
  if (!positions) return;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) positions[idx(x, y) * 3 + 1] = elevation[idx(x, y)] - 52;
  }
  if (posBuffer) {
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
  }
}

function mat4Perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2), nf = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0];
}
function mat4LookAt(eye, center, up) {
  let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
  let len = Math.hypot(zx, zy, zz); zx /= len; zy /= len; zz /= len;
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz); xx /= len; xy /= len; xz /= len;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  return [xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1];
}
function mat4Mul(a, b) {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

let camera = { yaw: -0.72, pitch: 0.86, distance: 148, panX: 0, panZ: 6 };
let pointer = null;
let pointerMoved = false;
canvas.addEventListener("pointerdown", e => {
  pointer = { x: e.clientX, y: e.clientY, shift: e.shiftKey, sx: e.offsetX, sy: e.offsetY };
  pointerMoved = false;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", e => {
  if (!pointer) return;
  const dxp = e.clientX - pointer.x, dyp = e.clientY - pointer.y;
  if (Math.hypot(e.offsetX - pointer.sx, e.offsetY - pointer.sy) > 4) pointerMoved = true;
  if (pointer.shift) {
    camera.panX -= dxp * 0.08;
    camera.panZ += dyp * 0.08;
  } else {
    camera.yaw += dxp * 0.006;
    camera.pitch = clamp(camera.pitch + dyp * 0.004, 0.28, 1.35);
  }
  pointer.x = e.clientX; pointer.y = e.clientY;
});
canvas.addEventListener("pointerup", e => {
  if (!pointerMoved && !pointer?.shift) {
    const x = clamp(Math.round((e.offsetX / canvas.clientWidth) * (N - 1)), 1, N - 2);
    const y = clamp(Math.round((e.offsetY / canvas.clientHeight) * (N - 1)), 1, N - 2);
    if (damSource.placementMode) {
      setDamSource(x, y);
      damSource.placementMode = false;
      document.getElementById("placeDam").classList.remove("teacher-active");
      outputs.damStatus.textContent = "moved by click";
    } else {
      setSelectedCell(x, y);
    }
  }
  pointer = null;
});
canvas.addEventListener("wheel", e => {
  e.preventDefault();
  camera.distance = clamp(camera.distance * (1 + e.deltaY * 0.001), 72, 235);
}, { passive: false });

function params() {
  return {
    rain: +controls.rainfall.value,
    breach: +controls.breach.value / 100,
    rough: +controls.roughness.value / 1000,
    drain: +controls.drainage.value / 100,
    absorb: +controls.absorption.value / 100,
    speed: +controls.speed.value / 10,
    tolerance: +controls.tolerance.value / 1000,
    maxIter: +controls.maxIter.value
  };
}

function sourceTermsForCell(x, y, dt, par, currentWater) {
  const k = idx(x, y);
  const u = x / (N - 1), v = y / (N - 1);
  const localized = Math.hypot(u - localizedRain.x, v - localizedRain.y) < localizedRain.radius ? localizedRain.boost : 0;
  const rainfall = ((par.rain / 1000) / 3600) * dt * (1 + localized);
  const drainage = (0.00011 + 0.00034 * par.drain * drainField[k]) * dt;
  const absorption = (0.00006 + 0.00018 * par.absorb * absorbField[k]) * dt;
  let damRelease = 0;
  if (damOpen) {
    const dist2 = (x - damSource.x) ** 2 + (y - damSource.y) ** 2;
    const releaseShape = Math.exp(-dist2 / Math.max(16, damSource.radius * damSource.radius * 1.35));
    damRelease = releaseShape * par.breach * breachRamp * damSource.volume * dt * 0.055;
  }
  const loss = Math.min(currentWater + rainfall + damRelease, drainage + absorption);
  return { rainfall, drainage, absorption, damRelease, loss, source: rainfall + damRelease - loss };
}

function captureSelectedComputation(before, work, dt, par, iteration, flows) {
  const x = selectedCell.x, y = selectedCell.y, k = idx(x, y);
  const source = sourceTermsForCell(x, y, dt, par, before[k]);
  const head = elevation[k] + work[k] * 7;
  const neighbors = [
    { name: "east", x: x + 1, y, k: idx(x + 1, y) },
    { name: "west", x: x - 1, y, k: idx(x - 1, y) },
    { name: "south", x, y: y + 1, k: idx(x, y + 1) },
    { name: "north", x, y: y - 1, k: idx(x, y - 1) }
  ].map(n => {
    const nHead = elevation[n.k] + work[n.k] * 7;
    return {
      ...n,
      elevation: elevation[n.k],
      water: work[n.k],
      head: nHead,
      slope: (head - nHead) / dx,
      flow: flows?.[n.name] || 0
    };
  });
  selectedComputation = {
    x, y,
    iteration,
    previous: before[k],
    afterSource: before[k] + source.source,
    updated: work[k],
    elevation: elevation[k],
    head,
    pressure: water[k] * gravity * 1000,
    velocity: velocity[k],
    roughness: par.rough + roughField[k],
    source,
    neighbors,
    residual: residualField[k],
    tolerance: par.tolerance
  };
}

function stepHydrology(dt) {
  const par = params();
  const before = new Float32Array(water);
  const work = new Float32Array(water);
  solverStats.volumeBefore = sumArray(water) * dx * dx;
  if (damOpen) breachRamp = clamp(breachRamp + dt * 0.22, 0, 1);

  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const k = idx(x, y);
      const src = sourceTermsForCell(x, y, dt, par, work[k]);
      work[k] = clamp(work[k] + src.source, 0, 5.5);
    }
  }

  velocity.fill(0);
  residualField.fill(0);
  let maxResidual = 0;
  let avgResidual = 0;
  let iterations = 0;
  const coeffBase = 0.18 * dt / Math.max(1, par.maxIter);

  for (let iter = 1; iter <= par.maxIter; iter++) {
    let iterResidual = 0;
    let iterAvg = 0;
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const k = idx(x, y);
        const old = work[k];
        const head = elevation[k] + work[k] * 7;
        const neigh = [
          { name: "east", k: idx(x + 1, y) },
          { name: "west", k: idx(x - 1, y) },
          { name: "south", k: idx(x, y + 1) },
          { name: "north", k: idx(x, y - 1) }
        ];
        let totalDrop = 0;
        for (const n of neigh) totalDrop += Math.max(0, head - (elevation[n.k] + work[n.k] * 7));
        let selectedFlows = null;
        if (x === selectedCell.x && y === selectedCell.y) selectedFlows = {};
        if (work[k] > 0.0001 && totalDrop > 0) {
          for (const n of neigh) {
            const drop = Math.max(0, head - (elevation[n.k] + work[n.k] * 7));
            if (drop <= 0) continue;
            const slope = drop / dx;
            const manning = clamp(1 - (par.rough + roughField[k]) * 4.3, 0.2, 0.95);
            const flux = Math.min(work[k] * 0.32 * (drop / totalDrop), coeffBase * Math.sqrt(gravity * slope) * work[k] * manning);
            work[k] -= flux;
            work[n.k] += flux;
            velocity[k] = Math.max(velocity[k], Math.sqrt(gravity * slope) * work[k] * 0.16);
            if (selectedFlows) selectedFlows[n.name] = flux;
          }
        }
        const r = Math.abs(work[k] - old);
        residualField[k] = Math.max(residualField[k], r);
        iterResidual = Math.max(iterResidual, r);
        iterAvg += r;
        if (x === selectedCell.x && y === selectedCell.y) captureSelectedComputation(before, work, dt, par, iter, selectedFlows);
      }
    }
    iterations = iter;
    maxResidual = iterResidual;
    avgResidual = iterAvg / ((N - 2) * (N - 2));
    if (maxResidual < par.tolerance) break;
  }

  for (let i = 0; i < water.length; i++) {
    water[i] = clamp(work[i], 0, 5.5);
    duration[i] = water[i] > 0.05 ? duration[i] + dt : Math.max(0, duration[i] - dt * 0.75);
    risk[i] = clamp(water[i] * 0.75 + velocity[i] * 0.28 + duration[i] * 0.004, 0, 1);
  }
  solverStats.iterations = iterations;
  solverStats.residual = maxResidual;
  solverStats.avgError = avgResidual;
  solverStats.converged = maxResidual < par.tolerance;
  solverStats.cfl = Math.max(...velocity) * dt / dx;
  solverStats.volumeAfter = sumArray(water) * dx * dx;
  solverStats.volumeDelta = solverStats.volumeAfter - solverStats.volumeBefore;
  convergenceHistory.push({ residual: maxResidual, avg: avgResidual, iterations });
  if (convergenceHistory.length > 80) convergenceHistory.shift();
  simTime += dt;
  if (!selectedComputation) captureSelectedComputation(before, water, dt, par, iterations, null);
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w; canvas.height = h;
    gl.viewport(0, 0, w, h);
  }
  for (const cnv of [chart, convergenceChart, stencilCanvas]) {
    const cw = Math.floor(cnv.clientWidth * dpr), ch = Math.floor(cnv.clientHeight * dpr);
    if (cnv.width !== cw || cnv.height !== ch) {
      cnv.width = cw;
      cnv.height = ch;
    }
  }
  const rw = Math.floor(rainLayer.clientWidth * dpr), rh = Math.floor(rainLayer.clientHeight * dpr);
  if (rainLayer.width !== rw || rainLayer.height !== rh) {
    rainLayer.width = rw;
    rainLayer.height = rh;
  }
}

function projectToScreen(m, x, y, z) {
  const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
  const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
  const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
  if (cw <= 0.001) return null;
  return {
    x: (cx / cw * 0.5 + 0.5) * rainLayer.width,
    y: (0.5 - cy / cw * 0.5) * rainLayer.height
  };
}

function terrainRainPolygon(mvp) {
  const samples = [
    [0, 0], [N - 1, 0], [N - 1, N - 1], [0, N - 1],
    [Math.floor(N / 2), 0], [N - 1, Math.floor(N / 2)],
    [Math.floor(N / 2), N - 1], [0, Math.floor(N / 2)]
  ];
  const pts = samples.map(([gx, gy]) => {
    const k = idx(gx, gy);
    return projectToScreen(
      mvp,
      (gx / (N - 1) - 0.5) * worldSize,
      elevation[k] - 52 + 8,
      (gy / (N - 1) - 0.5) * worldSize
    );
  }).filter(Boolean);
  if (pts.length < 3) return null;
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  return pts;
}

function drawRain(now, mvp) {
  const w = rainLayer.width, h = rainLayer.height;
  rain2d.clearRect(0, 0, w, h);
  const poly = terrainRainPolygon(mvp);
  if (!poly) return;
  rain2d.save();
  rain2d.beginPath();
  rain2d.moveTo(poly[0].x, poly[0].y);
  for (let i = 1; i < poly.length; i++) rain2d.lineTo(poly[i].x, poly[i].y);
  rain2d.closePath();
  rain2d.clip();
  const minX = Math.max(0, Math.min(...poly.map(p => p.x)) - 30);
  const maxX = Math.min(w, Math.max(...poly.map(p => p.x)) + 30);
  const minY = Math.max(0, Math.min(...poly.map(p => p.y)) - 80);
  const maxY = Math.min(h, Math.max(...poly.map(p => p.y)) + 30);
  const intensity = +controls.rainfall.value;
  const targetCount = Math.round(clamp(intensity, 0, 150) * 1.8);
  while (rainParticles.length < targetCount) {
    rainParticles.push({
      x: minX + Math.random() * Math.max(1, maxX - minX),
      y: minY + Math.random() * Math.max(1, maxY - minY),
      len: 12 + Math.random() * 20,
      speed: 6 + Math.random() * 9,
      drift: -1.4 + Math.random() * 0.8
    });
  }
  rainParticles.length = targetCount;
  rain2d.strokeStyle = `rgba(148, 222, 255, ${clamp(0.18 + intensity / 260, 0.18, 0.72)})`;
  rain2d.lineWidth = Math.max(1, rainLayer.width / 900);
  for (const p of rainParticles) {
    p.y += p.speed * (0.85 + intensity / 120);
    p.x += p.drift;
    if (p.y > maxY + p.len) {
      p.y = minY - p.len;
      p.x = minX + Math.random() * Math.max(1, maxX - minX);
    }
    if (p.x < minX - 20) p.x = maxX + 20;
    rain2d.beginPath();
    rain2d.moveTo(p.x, p.y);
    rain2d.lineTo(p.x + p.drift * 3, p.y + p.len);
    rain2d.stroke();
  }
  if (intensity > 70) {
    rain2d.fillStyle = `rgba(195, 234, 255, ${clamp((intensity - 70) / 360, 0, 0.24)})`;
    rain2d.fillRect(minX, minY, maxX - minX, maxY - minY);
  }
  rain2d.restore();
}

function updateSelectionField() {
  selectionField.fill(0);
  const x = selectedCell.x, y = selectedCell.y;
  selectionField[idx(x, y)] = 2;
  selectionField[idx(x + 1, y)] = 1;
  selectionField[idx(x - 1, y)] = 1;
  selectionField[idx(x, y + 1)] = 1;
  selectionField[idx(x, y - 1)] = 1;
  const sx = clamp(damSource.x, 1, N - 2), sy = clamp(damSource.y, 1, N - 2);
  selectionField[idx(sx, sy)] = Math.max(selectionField[idx(sx, sy)], 1.6);
  selectionField[idx(sx + 1, sy)] = Math.max(selectionField[idx(sx + 1, sy)], 0.75);
  selectionField[idx(sx - 1, sy)] = Math.max(selectionField[idx(sx - 1, sy)], 0.75);
  selectionField[idx(sx, sy + 1)] = Math.max(selectionField[idx(sx, sy + 1)], 0.75);
  selectionField[idx(sx, sy - 1)] = Math.max(selectionField[idx(sx, sy - 1)], 0.75);
}

function renderScene(now) {
  resize();
  const elapsed = now - lastFrameUpdate;
  const teacherDelay = teacherMode ? 650 : 0;
  if (running && elapsed >= teacherDelay) {
    const speed = teacherMode ? 0.25 : params().speed;
    const substeps = teacherMode ? 1 : Math.ceil(speed);
    for (let s = 0; s < substeps; s++) stepHydrology(0.52 * speed / substeps);
    lastFrameUpdate = now;
  }

  updateSelectionField();
  for (let i = 0; i < water.length; i++) {
    waterAttrib[i] = water[i];
    riskAttrib[i] = risk[i];
    residualAttrib[i] = clamp(residualField[i] / Math.max(params().tolerance, 0.001), 0, 1);
    selectAttrib[i] = selectionField[i];
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, waterBuffer.buffer);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, waterAttrib);
  gl.bindBuffer(gl.ARRAY_BUFFER, riskBuffer.buffer);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, riskAttrib);
  gl.bindBuffer(gl.ARRAY_BUFFER, residualBuffer.buffer);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, residualAttrib);
  gl.bindBuffer(gl.ARRAY_BUFFER, selectBuffer.buffer);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, selectAttrib);

  gl.clearColor(0.012, 0.016, 0.018, 1);
  gl.enable(gl.DEPTH_TEST);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const aspect = canvas.width / canvas.height;
  const proj = mat4Perspective(Math.PI / 4.2, aspect, 1, 700);
  const eye = [
    camera.panX + Math.sin(camera.yaw) * Math.cos(camera.pitch) * camera.distance,
    Math.sin(camera.pitch) * camera.distance * 0.82,
    camera.panZ + Math.cos(camera.yaw) * Math.cos(camera.pitch) * camera.distance
  ];
  const view = mat4LookAt(eye, [camera.panX, -12, camera.panZ], [0, 1, 0]);
  const mvp = mat4Mul(proj, view);
  gl.uniformMatrix4fv(uMvp, false, new Float32Array(mvp));
  gl.uniform1f(uTime, now * 0.001);
  gl.uniform1f(uWaterScale, 5.2);
  gl.uniform1f(uShowGrid, overlays.grid ? 1 : 0);
  gl.uniform1f(uShowWater, overlays.water ? 1 : 0);
  gl.uniform1f(uShowRisk, overlays.risk ? 1 : 0);
  gl.uniform1f(uShowResidual, overlays.residual ? 1 : 0);
  gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
  drawRain(now, mvp);
  updateAudioMix();

  updateDashboard();
  requestAnimationFrame(renderScene);
}

function updateDashboard() {
  let flooded = 0, peak = 0, peakV = 0, riskSum = 0, highRisk = 0;
  for (let i = 0; i < water.length; i++) {
    if (water[i] > 0.08) flooded++;
    if (risk[i] > 0.62) highRisk++;
    peak = Math.max(peak, water[i]);
    peakV = Math.max(peakV, velocity[i]);
    riskSum += risk[i];
  }
  const areaPct = flooded / water.length * 100;
  outputs.simClock.textContent = `t = ${(simTime / 60).toFixed(1)} min`;
  outputs.floodArea.textContent = `${areaPct.toFixed(1)}%`;
  outputs.peakDepth.textContent = `${peak.toFixed(2)} m`;
  outputs.peakVelocity.textContent = `${peakV.toFixed(2)} m/s`;
  outputs.population.textContent = Math.round(areaPct * 420 + riskSum * 1.3).toLocaleString();
  outputs.solverIterations.textContent = String(solverStats.iterations);
  outputs.residualError.textContent = fmt(solverStats.residual, 4);
  outputs.riskCells.textContent = highRisk.toLocaleString();
  outputs.waterVolume.textContent = `${Math.round(solverStats.volumeAfter).toLocaleString()} m3`;
  history.push({ area: areaPct, depth: peak, velocity: peakV });
  if (history.length > 72) history.shift();
  drawChart();
  drawConvergenceChart();
  updateMatrix();
  updateWalkthrough();
  drawStencil();
}

function drawGridChart(ctx, cnv) {
  const w = cnv.width, h = cnv.height;
  ctx.clearRect(0, 0, w, h);
  ctx.strokeStyle = "rgba(178,224,255,.18)";
  ctx.lineWidth = 1;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath(); ctx.moveTo(0, h * i / 4); ctx.lineTo(w, h * i / 4); ctx.stroke();
  }
}

function drawChart() {
  const w = chart.width, h = chart.height;
  drawGridChart(c2d, chart);
  function line(key, color, scale) {
    c2d.strokeStyle = color;
    c2d.lineWidth = 2;
    c2d.beginPath();
    history.forEach((d, i) => {
      const x = i / Math.max(1, history.length - 1) * w;
      const y = h - clamp(d[key] / scale, 0, 1) * h * 0.86 - h * 0.07;
      if (i === 0) c2d.moveTo(x, y); else c2d.lineTo(x, y);
    });
    c2d.stroke();
  }
  line("area", "#43d9ff", 80);
  line("depth", "#ff984d", 3.5);
  line("velocity", "#ff4f5e", 3.2);
}

function drawConvergenceChart() {
  const w = convergenceChart.width, h = convergenceChart.height;
  drawGridChart(conv2d, convergenceChart);
  conv2d.strokeStyle = "#ff4fce";
  conv2d.lineWidth = 2;
  conv2d.beginPath();
  convergenceHistory.forEach((d, i) => {
    const x = i / Math.max(1, convergenceHistory.length - 1) * w;
    const y = h - clamp(d.residual / Math.max(params().tolerance * 8, 0.001), 0, 1) * h * 0.82 - h * 0.09;
    if (i === 0) conv2d.moveTo(x, y); else conv2d.lineTo(x, y);
  });
  conv2d.stroke();
  conv2d.fillStyle = "rgba(238,248,255,.78)";
  conv2d.font = `${Math.max(10, h * 0.14)}px ui-monospace, Consolas`;
  conv2d.fillText(`residual ${fmt(solverStats.residual, 4)} | avg ${fmt(solverStats.avgError, 5)} | ${solverStats.converged ? "converged" : "max iter"}`, 10, 18);
}

function matrixValues(field, size, formatter, colorFn, targetId) {
  const target = document.getElementById(targetId);
  target.style.gridTemplateColumns = `repeat(${size}, minmax(0, 1fr))`;
  target.innerHTML = "";
  const half = Math.floor(size / 2);
  for (let y = selectedCell.y - half; y <= selectedCell.y + half; y++) {
    for (let x = selectedCell.x - half; x <= selectedCell.x + half; x++) {
      const xx = clamp(x, 0, N - 1), yy = clamp(y, 0, N - 1);
      const k = idx(xx, yy);
      const div = document.createElement("div");
      div.className = "heat-cell";
      if (xx === selectedCell.x && yy === selectedCell.y) div.classList.add("selected");
      if (Math.abs(xx - selectedCell.x) + Math.abs(yy - selectedCell.y) === 1) div.classList.add("neighbor");
      div.textContent = formatter(field[k]);
      div.style.background = colorFn(field[k]);
      target.appendChild(div);
    }
  }
}

function updateMatrix() {
  const size = +controls.matrixSize.value;
  outputs.matrixSizeOut.textContent = `${size}x${size}`;
  const eMin = Math.min(...elevation), eMax = Math.max(...elevation);
  matrixValues(elevation, size, v => v.toFixed(0), v => `rgba(${40 + 130 * ((v - eMin) / (eMax - eMin || 1))}, ${95 + 100 * ((v - eMin) / (eMax - eMin || 1))}, 92, .9)`, "elevationMatrix");
  matrixValues(water, size, v => v.toFixed(2), v => `rgba(38, ${70 + 160 * clamp(v / 1.5, 0, 1)}, 255, ${0.25 + 0.65 * clamp(v / 1.5, 0, 1)})`, "waterMatrix");
  matrixValues(velocity, size, v => v.toFixed(1), v => `rgba(255, ${120 + 90 * (1 - clamp(v / 2.4, 0, 1))}, 40, ${0.25 + 0.65 * clamp(v / 2.4, 0, 1)})`, "velocityMatrix");
  matrixValues(risk, size, v => v.toFixed(2), v => `rgba(255, ${220 - 190 * clamp(v, 0, 1)}, ${70 - 35 * clamp(v, 0, 1)}, ${0.25 + 0.65 * clamp(v, 0, 1)})`, "riskMatrix");

  const cx = selectedCell.x, cy = selectedCell.y;
  let rows = [];
  const half = Math.floor(size / 2);
  for (let y = cy - half; y <= cy + half; y++) {
    let row = [];
    for (let x = cx - half; x <= cx + half; x++) {
      const k = idx(clamp(x, 0, N - 1), clamp(y, 0, N - 1));
      row.push(`${elevation[k].toFixed(0)}/${water[k].toFixed(2)}/${velocity[k].toFixed(1)}`);
    }
    rows.push(row.join("  "));
  }
  outputs.matrixReadout.textContent = "cell = elevation(m) / water(m) / velocity(m/s)\n\n" + rows.join("\n");
}

function updateWalkthrough() {
  if (!selectedComputation) return;
  const c = selectedComputation;
  const flowSum = c.neighbors.reduce((s, n) => s + Math.max(0, n.flow), 0);
  outputs.walkthrough.innerHTML = `
    <span>Previous h</span><b>${fmt(c.previous)} m</b>
    <span>Rainfall term</span><b>+${fmt(c.source.rainfall, 5)} m</b>
    <span>Dam release</span><b>+${fmt(c.source.damRelease, 5)} m</b>
    <span>Absorption + drainage</span><b>-${fmt(c.source.loss, 5)} m</b>
    <span>After source update</span><b>${fmt(c.afterSource)} m</b>
    <span>Hydraulic head z+h</span><b>${fmt(c.head)} m</b>
    <span>Outflow transfer</span><b>${fmt(flowSum, 5)} m</b>
    <span>Updated h</span><b>${fmt(c.updated)} m</b>
    <span>Residual |new-old|</span><b>${fmt(c.residual, 5)} m</b>
    <span>Iteration / tolerance</span><b>${c.iteration} / ${fmt(c.tolerance, 4)}</b>
  `;
  const steepest = c.neighbors.reduce((best, n) => n.slope > best.slope ? n : best, c.neighbors[0]);
  outputs.teacherNarration.textContent =
    `Solver explanation: Cell [${c.x},${c.y}] has elevation ${fmt(c.elevation, 2)} m and water depth ${fmt(c.updated, 3)} m. ` +
    `Its hydraulic head is compared with east, west, north and south neighbors. ` +
    `The largest positive finite difference is toward ${steepest.name} with slope ${fmt(steepest.slope, 4)}. ` +
    `Gauss-Seidel immediately writes the new value back into the matrix, so later cells in this same iteration use the freshest estimate.`;
  updateEquationPanel(c, flowSum);
}

function updateWeatherReadout(message = "") {
  outputs.weatherReadout.innerHTML = `
    <span>Location</span><b>${liveWeather.city}</b>
    <span>Rainfall forcing</span><b>${fmt(liveWeather.rainfall, 1)} mm/h</b>
    <span>Forecast precipitation</span><b>${fmt(liveWeather.precipitation, 2)} mm</b>
    <span>Rain probability</span><b>${fmt(liveWeather.probability, 0)}%</b>
    <span>Temperature</span><b>${fmt(liveWeather.temperature, 1)} C</b>
    <span>Wind speed</span><b>${fmt(liveWeather.wind, 1)} km/h</b>
    <span>Timestamp</span><b>${liveWeather.time || "not fetched"}</b>
    <span>Status</span><b>${message || outputs.weatherStatus.textContent}</b>
  `;
}

function initAudio() {
  if (audio.ctx) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  audio.ctx = new Ctx();
  const bufferSize = audio.ctx.sampleRate * 2;
  const buffer = audio.ctx.createBuffer(1, bufferSize, audio.ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
  audio.rainSource = audio.ctx.createBufferSource();
  audio.rainSource.buffer = buffer;
  audio.rainSource.loop = true;
  audio.rainFilter = audio.ctx.createBiquadFilter();
  audio.rainFilter.type = "highpass";
  audio.rainFilter.frequency.value = 900;
  audio.rainGain = audio.ctx.createGain();
  audio.rainGain.gain.value = 0;
  audio.rainSource.connect(audio.rainFilter);
  audio.rainFilter.connect(audio.rainGain);
  audio.rainGain.connect(audio.ctx.destination);
  audio.rainSource.start();
}

function updateAudioMix() {
  if (!audio.enabled || !audio.rainGain) return;
  const rain = +controls.rainfall.value;
  const target = clamp(rain / 150, 0, 1) * 0.12;
  audio.rainGain.gain.setTargetAtTime(target, audio.ctx.currentTime, 0.08);
  audio.rainFilter.frequency.setTargetAtTime(700 + rain * 12, audio.ctx.currentTime, 0.12);
}

function playBreachSound() {
  if (!audio.enabled || !audio.ctx) return;
  const osc = audio.ctx.createOscillator();
  const gain = audio.ctx.createGain();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(72, audio.ctx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(34, audio.ctx.currentTime + 1.2);
  gain.gain.setValueAtTime(0.18, audio.ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.ctx.currentTime + 1.4);
  osc.connect(gain);
  gain.connect(audio.ctx.destination);
  osc.start();
  osc.stop(audio.ctx.currentTime + 1.45);
}

function toggleSound() {
  initAudio();
  if (!audio.ctx) return;
  audio.enabled = !audio.enabled;
  if (audio.ctx.state === "suspended") audio.ctx.resume();
  document.getElementById("soundToggle").textContent = audio.enabled ? "Sound On" : "Sound Off";
  if (!audio.enabled && audio.rainGain) audio.rainGain.gain.setTargetAtTime(0, audio.ctx.currentTime, 0.05);
}

async function fetchLiveWeather() {
  const [lat, lon, city] = controls.weatherCity.value.split(",");
  if (city === "Virtual") {
    outputs.weatherStatus.textContent = "manual";
    updateWeatherReadout("virtual terrain uses manual or incident rain");
    return;
  }
  outputs.weatherStatus.textContent = "fetching";
  updateWeatherReadout("fetching live forecast");
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,precipitation,rain,wind_speed_10m&hourly=precipitation,precipitation_probability,rain&forecast_days=1&timezone=auto`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const hourIndex = Math.max(0, data.hourly?.time?.indexOf(data.current?.time) ?? 0);
    const hourlyRain = data.hourly?.rain?.[hourIndex] ?? data.current?.rain ?? 0;
    const hourlyPrecip = data.hourly?.precipitation?.[hourIndex] ?? data.current?.precipitation ?? 0;
    const probability = data.hourly?.precipitation_probability?.[hourIndex] ?? 0;
    const rainRate = Math.max(hourlyRain, hourlyPrecip);
    liveWeather = {
      city,
      rainfall: clamp(rainRate * (1 + probability / 180), 0, 150),
      precipitation: hourlyPrecip,
      probability,
      temperature: data.current?.temperature_2m ?? 0,
      wind: data.current?.wind_speed_10m ?? 0,
      time: data.current?.time ?? "",
      source: "Open-Meteo"
    };
    outputs.weatherStatus.textContent = "live";
    updateWeatherReadout("ready to apply");
  } catch (err) {
    outputs.weatherStatus.textContent = "fallback";
    const cityFallback = city || "Bengaluru";
    liveWeather = {
      city: cityFallback,
      rainfall: 38,
      precipitation: 0,
      probability: 0,
      temperature: 0,
      wind: 0,
      time: "network unavailable",
      source: "manual fallback"
    };
    updateWeatherReadout("API unavailable, fallback rainfall kept");
  }
}

function applyLiveWeather() {
  controls.rainSource.value = "live";
  controls.rainfall.value = Math.round(clamp(liveWeather.rainfall, 0, 150));
  syncOutputs();
  outputs.weatherStatus.textContent = liveWeather.source === "Open-Meteo" ? "applied" : "fallback applied";
  updateWeatherReadout("rainfall slider updated");
}

function applyIncidentScenario() {
  const scenario = controls.incidentScenario.value;
  controls.rainSource.value = "incident";
  const presets = {
    bengaluru_2022: {
      cityIndex: 1, terrain: "bengaluru", rain: 118, drainage: 18, absorption: 10, breach: 55, dam: [52, 43],
      label: "Bengaluru East Floods, 2022",
      impact: "Reconstruction preset: intense rainfall over east Bengaluru with constrained storm-water drainage and lake-chain overflow behavior near Bellandur-Varthur style basins. Reported impacts included extensive inundation in the tech corridor and thousands of homes affected."
    },
    mumbai_2005: {
      cityIndex: 2, terrain: "mumbai", rain: 150, drainage: 12, absorption: 6, breach: 15, dam: [42, 34],
      label: "Mumbai 26 July Flood, 2005",
      impact: "Reconstruction preset: extreme 24-hour rainfall concentrated over a low coastal city surface with poor drainage capacity. NASA Earth Observatory reports about 942 mm rain over Mumbai in 24 hours on 26 July 2005."
    },
    chennai_2015: {
      cityIndex: 3, terrain: "chennai", rain: 140, drainage: 14, absorption: 8, breach: 35, dam: [55, 42],
      label: "Chennai Floods, Dec 2015",
      impact: "Reconstruction preset: coastal floodplain, extreme northeast monsoon rainfall, low-lying built-up areas, and reservoir/lake release stress. Attribution and disaster reports identify drainage encroachment, loss of water bodies, and low-lying exposure as key impact factors."
    },
    delhi_2023: {
      cityIndex: 4, terrain: "delhi", rain: 75, drainage: 22, absorption: 15, breach: 70, dam: [56, 34],
      label: "Delhi Yamuna Floodplain, 2023",
      impact: "Reconstruction preset: river floodplain surge with external inflow dominating local rainfall. The source point represents upstream river/floodplain water entering low-lying urban cells."
    },
    kathmandu_basin: {
      cityIndex: 5, terrain: "kathmandu", rain: 105, drainage: 18, absorption: 16, breach: 42, dam: [31, 25],
      label: "Kathmandu valley basin flood",
      impact: "Reconstruction preset: bowl-shaped valley terrain where water collects in the lower basin while steeper rim cells accelerate runoff."
    },
    dam_breach: {
      cityIndex: 0, terrain: "virtual", rain: 48, drainage: 32, absorption: 20, breach: 90, dam: [18, 27],
      label: "Generic upstream dam breach",
      impact: "Controlled numerical test: virtual terrain, high breach size, upstream release source, and moderate rain to show flood-wave propagation and Gauss-Seidel cell updates clearly."
    }
  };
  const p = presets[scenario];
  controls.weatherCity.selectedIndex = p.cityIndex;
  generateTerrain(p.terrain);
  controls.rainfall.value = p.rain;
  controls.drainage.value = p.drainage;
  controls.absorption.value = p.absorption;
  controls.breach.value = p.breach;
  setDamSource(p.dam[0], p.dam[1]);
  damOpen = true;
  breachRamp = 0;
  outputs.damStatus.textContent = "incident source active";
  outputs.weatherStatus.textContent = "incident";
  outputs.terrainStatus.textContent = p.label;
  outputs.incidentImpact.textContent = p.impact;
  liveWeather = { ...liveWeather, city: p.label, rainfall: p.rain, precipitation: p.rain, probability: 100, time: "scenario forcing", source: "Incident preset" };
  syncOutputs();
  updateWeatherReadout("incident scenario applied");
  playBreachSound();
}

function updateEquationPanel(c, flowSum) {
  const hVisit = c.updated + flowSum;
  const gsInflow = hVisit - c.afterSource;
  const strongest = c.neighbors.reduce((best, n) => n.flow > best.flow ? n : best, c.neighbors[0]);
  const neighborRows = c.neighbors.map(n =>
    `${n.name.padEnd(5)} H=${fmt(n.head, 3)} drop=${fmt(Math.max(0, c.head - n.head), 3)} S=${fmt(n.slope, 5)} Q=${fmt(n.flow, 5)}`
  ).join("\n");
  outputs.equationPanel.innerHTML = `
    <div class="equation-card wide"><b>Selected cell equation being solved</b><code>Cell [${c.x},${c.y}], Gauss-Seidel iteration ${c.iteration}

Unknown: h[i,j] = water depth in this cell
Known parameters: z=${fmt(c.elevation, 3)} m, dx=${fmt(dx, 3)} m, g=${gravity}

Update form:
h_new = h_old + rainfall + dam_release - local_loss + GS_inflow - outgoing_flux
h_new = h_old + R + B - L + I_GS - sum(Q)</code></div>

    <div class="equation-card"><b>1. Source and loss step</b><code>h_old = ${fmt(c.previous, 5)}
R = ${fmt(c.source.rainfall, 6)}
B = ${fmt(c.source.damRelease, 6)}
L = min(h_old + R + B, drainage + absorption)
L = ${fmt(c.source.loss, 6)}

h_source = h_old + R + B - L
h_source = ${fmt(c.previous, 5)} + ${fmt(c.source.rainfall, 6)} + ${fmt(c.source.damRelease, 6)} - ${fmt(c.source.loss, 6)}
h_source = ${fmt(c.afterSource, 5)} m</code></div>

    <div class="equation-card"><b>2. Hydraulic head</b><code>H = z + 7h
H_center = ${fmt(c.elevation, 3)} + 7(${fmt(hVisit, 5)})
H_center = ${fmt(c.head, 3)} m

Water flows only where:
H_center > H_neighbor</code></div>

    <div class="equation-card"><b>3. Neighbor finite differences</b><code>${neighborRows}</code></div>

    <div class="equation-card"><b>4. Example flux calculation</b><code>Strongest outgoing neighbor: ${strongest.name}

drop = max(0, H_center - H_${strongest.name})
drop = ${fmt(Math.max(0, c.head - strongest.head), 5)}

slope = drop / dx
slope = ${fmt(Math.max(0, c.head - strongest.head), 5)} / ${fmt(dx, 3)}
slope = ${fmt(strongest.slope, 5)}

Q_${strongest.name} = min(water_share, k sqrt(g slope) h roughness)
Q_${strongest.name} = ${fmt(strongest.flow, 6)} m</code></div>

    <div class="equation-card"><b>5. Gauss-Seidel write-back</b><code>Earlier cells in this same sweep may already
have written water into this cell.

I_GS = h_when_visited - h_source
I_GS = ${fmt(hVisit, 5)} - ${fmt(c.afterSource, 5)}
I_GS = ${fmt(gsInflow, 6)} m

sum(Q_out) = ${fmt(flowSum, 6)}

h_new = h_source + I_GS - sum(Q_out)
h_new = ${fmt(c.afterSource, 5)} + ${fmt(gsInflow, 6)} - ${fmt(flowSum, 6)}
h_new = ${fmt(c.updated, 5)} m</code></div>

    <div class="equation-card"><b>6. Residual and repeat test</b><code>residual_cell = |h_new - h_when_visited|
residual_cell = ${fmt(c.residual, 6)} m

max residual over grid = ${fmt(solverStats.residual, 6)}
tolerance = ${fmt(c.tolerance, 6)}

if max residual > tolerance:
  repeat another Gauss-Seidel sweep
else:
  accept timestep solution

status = ${solverStats.converged ? "converged" : "needs more iterations"}</code></div>

    <div class="equation-card"><b>7. Stability and conservation</b><code>CFL approx = vmax dt / dx
CFL = ${fmt(solverStats.cfl, 3)}

Water volume before = ${fmt(solverStats.volumeBefore, 2)} m3
Water volume after  = ${fmt(solverStats.volumeAfter, 2)} m3
Volume change       = ${fmt(solverStats.volumeDelta, 2)} m3</code></div>
  `;
}

function drawStencil() {
  const w = stencilCanvas.width, h = stencilCanvas.height;
  stencil2d.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2;
  const cell = Math.min(w, h) / 4.6;
  const c = selectedComputation;
  if (!c) return;
  const cells = [
    { name: "N", dx: 0, dy: -1, data: c.neighbors[3] },
    { name: "W", dx: -1, dy: 0, data: c.neighbors[1] },
    { name: "C", dx: 0, dy: 0, data: c },
    { name: "E", dx: 1, dy: 0, data: c.neighbors[0] },
    { name: "S", dx: 0, dy: 1, data: c.neighbors[2] }
  ];
  for (const item of cells) {
    const x = cx + item.dx * cell, y = cy + item.dy * cell;
    stencil2d.fillStyle = item.name === "C" ? "rgba(67,217,255,.42)" : "rgba(10,28,36,.82)";
    stencil2d.strokeStyle = item.name === "C" ? "#ffffff" : "rgba(67,217,255,.55)";
    stencil2d.lineWidth = 2;
    stencil2d.fillRect(x - cell * 0.42, y - cell * 0.32, cell * 0.84, cell * 0.64);
    stencil2d.strokeRect(x - cell * 0.42, y - cell * 0.32, cell * 0.84, cell * 0.64);
    stencil2d.fillStyle = "#eef8ff";
    stencil2d.font = `${Math.max(10, cell * 0.16)}px ui-monospace, Consolas`;
    const head = item.name === "C" ? c.head : item.data.head;
    stencil2d.fillText(`${item.name} H=${fmt(head, 1)}`, x - cell * 0.34, y - 4);
    stencil2d.fillText(`h=${fmt(item.name === "C" ? c.updated : item.data.water, 2)}`, x - cell * 0.34, y + 13);
  }
  for (const n of c.neighbors) {
    if (n.flow <= 0) continue;
    const target = n.name === "east" ? [cx + cell * 0.62, cy] : n.name === "west" ? [cx - cell * 0.62, cy] : n.name === "south" ? [cx, cy + cell * 0.55] : [cx, cy - cell * 0.55];
    stencil2d.strokeStyle = "#43d9ff";
    stencil2d.lineWidth = 2 + clamp(n.flow * 160, 0, 6);
    stencil2d.beginPath();
    stencil2d.moveTo(cx, cy);
    stencil2d.lineTo(target[0], target[1]);
    stencil2d.stroke();
  }
}

function setSelectedCell(x, y) {
  selectedCell.x = clamp(x, 1, N - 2);
  selectedCell.y = clamp(y, 1, N - 2);
  controls.cellX.value = selectedCell.x;
  controls.cellY.value = selectedCell.y;
  outputs.cellXOut.textContent = selectedCell.x;
  outputs.cellYOut.textContent = selectedCell.y;
  outputs.selectedCellLabel.textContent = `cell [${selectedCell.x},${selectedCell.y}]`;
  selectedComputation = null;
  captureSelectedComputation(water, water, 0.52, params(), solverStats.iterations, null);
}

function updateDamReadout() {
  const k = idx(damSource.x, damSource.y);
  outputs.damReadout.innerHTML = `
    <span>Source cell</span><b>[${damSource.x},${damSource.y}]</b>
    <span>Terrain elevation</span><b>${fmt(elevation[k], 2)} m</b>
    <span>Reservoir multiplier</span><b>${fmt(damSource.volume, 1)}x</b>
    <span>Breach size</span><b>${controls.breach.value}%</b>
    <span>Mode</span><b>${damSource.placementMode ? "click terrain to place" : "slider/cell controlled"}</b>
    <span>Release state</span><b>${damOpen ? "breaching" : "armed"}</b>
  `;
}

function setDamSource(x, y) {
  damSource.x = clamp(Math.round(x), 2, N - 3);
  damSource.y = clamp(Math.round(y), 2, N - 3);
  controls.damX.value = damSource.x;
  controls.damY.value = damSource.y;
  outputs.damXOut.textContent = damSource.x;
  outputs.damYOut.textContent = damSource.y;
  updateDamReadout();
}

function applyCityTerrainFromWeatherSelection() {
  const city = controls.weatherCity.value.split(",")[2]?.toLowerCase() || "bengaluru";
  const cityToTerrain = {
    virtual: "virtual",
    bengaluru: "bengaluru",
    mumbai: "mumbai",
    chennai: "chennai",
    delhi: "delhi",
    kathmandu: "kathmandu"
  };
  generateTerrain(cityToTerrain[city] || "procedural");
  if (city === "virtual") {
    setDamSource(18, 27);
    localizedRain = { x: 0.33, y: 0.42, radius: 0.22, boost: 1.0 };
  } else if (city === "bengaluru") {
    setDamSource(20, 24);
    localizedRain = { x: 0.66, y: 0.58, radius: 0.18, boost: 1.4 };
  } else if (city === "mumbai") {
    setDamSource(42, 34);
    localizedRain = { x: 0.25, y: 0.50, radius: 0.22, boost: 1.7 };
  } else if (city === "chennai") {
    setDamSource(52, 39);
    localizedRain = { x: 0.72, y: 0.52, radius: 0.2, boost: 1.5 };
  } else if (city === "delhi") {
    setDamSource(50, 31);
    localizedRain = { x: 0.67, y: 0.46, radius: 0.18, boost: 1.2 };
  } else if (city === "kathmandu") {
    setDamSource(31, 25);
    localizedRain = { x: 0.50, y: 0.48, radius: 0.16, boost: 1.3 };
  }
  outputs.terrainStatus.textContent = city === "virtual" ? "Virtual teaching terrain" : `${city.charAt(0).toUpperCase() + city.slice(1)} city terrain preset`;
  outputs.weatherStatus.textContent = "city terrain loaded";
  outputs.incidentImpact.textContent = "City terrain loaded. Choose manual, live weather, or an incident scenario to define rainfall and impact conditions.";
  updateWeatherReadout("city terrain loaded");
}

function syncOutputs() {
  outputs.rainOut.textContent = controls.rainfall.value;
  outputs.breachOut.textContent = controls.breach.value;
  outputs.roughOut.textContent = (+controls.roughness.value / 1000).toFixed(3);
  outputs.drainOut.textContent = controls.drainage.value;
  outputs.absorbOut.textContent = controls.absorption.value;
  outputs.speedOut.textContent = (+controls.speed.value / 10).toFixed(1);
  outputs.tolOut.textContent = (+controls.tolerance.value / 1000).toFixed(3);
  outputs.iterOut.textContent = controls.maxIter.value;
  outputs.cellXOut.textContent = controls.cellX.value;
  outputs.cellYOut.textContent = controls.cellY.value;
  damSource.volume = +controls.reservoirVolume.value / 10;
  outputs.damXOut.textContent = controls.damX.value;
  outputs.damYOut.textContent = controls.damY.value;
  outputs.reservoirOut.textContent = damSource.volume.toFixed(1);
  updateDamReadout();
}

Object.values(controls).forEach(el => {
  if (!el) return;
  el.addEventListener("input", () => {
    syncOutputs();
    if (el === controls.cellX || el === controls.cellY) setSelectedCell(+controls.cellX.value, +controls.cellY.value);
    if (el === controls.damX || el === controls.damY) setDamSource(+controls.damX.value, +controls.damY.value);
  });
});

document.getElementById("playPause").addEventListener("click", e => {
  running = !running;
  e.currentTarget.textContent = running ? "Pause" : "Run";
});
document.getElementById("teacherMode").addEventListener("click", e => {
  teacherMode = !teacherMode;
  e.currentTarget.classList.toggle("teacher-active", teacherMode);
  if (teacherMode) running = true;
});
document.getElementById("singleStep").addEventListener("click", () => {
  running = false;
  document.getElementById("playPause").textContent = "Run";
  stepHydrology(0.52);
  updateDashboard();
});
controls.weatherCity.addEventListener("change", applyCityTerrainFromWeatherSelection);
document.getElementById("placeDam").addEventListener("click", e => {
  damSource.placementMode = !damSource.placementMode;
  e.currentTarget.classList.toggle("teacher-active", damSource.placementMode);
  outputs.damStatus.textContent = damSource.placementMode ? "click terrain" : "fixed source";
  updateDamReadout();
});
document.getElementById("moveDamToCell").addEventListener("click", () => {
  setDamSource(selectedCell.x, selectedCell.y);
  outputs.damStatus.textContent = "moved to selected";
});
document.getElementById("fetchWeather").addEventListener("click", fetchLiveWeather);
document.getElementById("applyWeather").addEventListener("click", applyLiveWeather);
document.getElementById("applyIncident").addEventListener("click", applyIncidentScenario);
document.getElementById("soundToggle").addEventListener("click", toggleSound);
document.getElementById("resetSim").addEventListener("click", () => {
  initializeFields();
  history = [];
  convergenceHistory = [];
  simTime = 0;
  damOpen = false;
  breachRamp = 0;
  selectedComputation = null;
  outputs.damStatus.textContent = "fixed source";
  outputs.incidentImpact.textContent = "";
  updateDamReadout();
});
document.getElementById("burstDam").addEventListener("click", () => {
  damOpen = true;
  breachRamp = 0;
  outputs.damStatus.textContent = "breach active";
  updateDamReadout();
  playBreachSound();
});

document.querySelectorAll("[data-scenario]").forEach(btn => {
  btn.addEventListener("click", () => {
    const s = btn.dataset.scenario;
    if (s === "storm") { controls.rainfall.value = 82; localizedRain = { x: 0.52, y: 0.35, radius: 0.22, boost: 1.9 }; }
    if (s === "cloudburst") { controls.rainfall.value = 145; localizedRain = { x: 0.40, y: 0.46, radius: 0.14, boost: 3.6 }; }
    if (s === "blocked") controls.drainage.value = 8;
    if (s === "climate") controls.rainfall.value = Math.min(150, Math.round(+controls.rainfall.value * 1.2));
    if (s === "urban") { controls.absorption.value = 8; controls.roughness.value = 34; }
    if (s === "multi") { damOpen = true; controls.breach.value = 82; controls.rainfall.value = 105; }
    syncOutputs();
  });
});

document.querySelectorAll("[data-terrain]").forEach(btn => {
  btn.addEventListener("click", () => {
    generateTerrain(btn.dataset.terrain);
    history = [];
    convergenceHistory = [];
    simTime = 0;
  });
});

document.querySelectorAll(".tabs button").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach(b => b.classList.remove("active"));
    document.querySelectorAll(".tab-page").forEach(p => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`${btn.dataset.tab}Tab`).classList.add("active");
  });
});

function normalizeImportedGrid(values, width, height) {
  let min = Infinity, max = -Infinity;
  for (const v of values) { min = Math.min(min, v); max = Math.max(max, v); }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const sx = Math.round((x / (N - 1)) * (width - 1));
      const sy = Math.round((y / (N - 1)) * (height - 1));
      const raw = values[sy * width + sx];
      elevation[idx(x, y)] = 28 + 58 * ((raw - min) / (max - min || 1));
    }
  }
  initializeFields();
  updatePositionBuffer();
  history = [];
  convergenceHistory = [];
  simTime = 0;
}

document.getElementById("csvImport").addEventListener("change", async e => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const rows = text.trim().split(/\r?\n/).map(r => r.split(/,|\s+/).map(Number).filter(Number.isFinite));
  const width = Math.max(...rows.map(r => r.length));
  const height = rows.length;
  const values = [];
  for (const row of rows) for (let x = 0; x < width; x++) values.push(row[x] ?? row[row.length - 1] ?? 0);
  normalizeImportedGrid(values, width, height);
  outputs.terrainStatus.textContent = `CSV DEM: ${file.name}`;
});

document.getElementById("heightmapImport").addEventListener("change", e => {
  const file = e.target.files[0];
  if (!file) return;
  const img = new Image();
  img.onload = () => {
    const off = document.createElement("canvas");
    off.width = img.width;
    off.height = img.height;
    const ctx = off.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, img.width, img.height).data;
    const values = [];
    for (let i = 0; i < data.length; i += 4) values.push((data[i] + data[i + 1] + data[i + 2]) / 3);
    normalizeImportedGrid(values, img.width, img.height);
    outputs.terrainStatus.textContent = `heightmap DEM: ${file.name}`;
  };
  img.src = URL.createObjectURL(file);
});

document.getElementById("toggleGrid").addEventListener("change", e => overlays.grid = e.target.checked);
document.getElementById("toggleWater").addEventListener("change", e => overlays.water = e.target.checked);
document.getElementById("toggleRisk").addEventListener("change", e => overlays.risk = e.target.checked);
document.getElementById("toggleResidual").addEventListener("change", e => overlays.residual = e.target.checked);

generateTerrain("virtual");
syncOutputs();
setDamSource(18, 27);
outputs.terrainStatus.textContent = "Virtual teaching terrain";
setSelectedCell(selectedCell.x, selectedCell.y);
updateWeatherReadout("not connected");
requestAnimationFrame(renderScene);
