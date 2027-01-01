import { scenarios, solve } from './scenarios.mjs';
import { pose } from '../../src/vehicle/clearance.ts';
import { rad, turn, start } from '../../src/vehicle/runtime.ts';
const $ = (id) => document.getElementById(id),
  canvas = document.querySelector('canvas'),
  ctx = canvas.getContext('2d');
const tests = scenarios(profiles),
  layers = { 'Swept area': true, Axles: true, 'Turn centre': true, Requested: true, Outlines: true };
const mask = document.createElement('canvas'),
  ink = mask.getContext('2d');
let maskKey;
let index,
  t,
  p,
  result,
  issue,
  hit,
  time,
  duration,
  running = false,
  theta = 0,
  tilt = 0,
  last = 0,
  paths,
  preview,
  extents,
  drag,
  raf;
const fixed = (x, n = 1) => x.toFixed(n);
function pause() {
  running = false;
  $('play').textContent = 'Play';
  cancelAnimationFrame(raf);
}
function load(i) {
  pause();
  index = (i + tests.length) % tests.length;
  $('cases').selectedIndex = index;
  t = tests[index];
  ({ p, result, issue, hit } = solve(profiles, t));
  duration = result.states.at(-1).timeS;
  time = hit ? hit.fromS : duration * 0.42;
  if (t.dump) time = 6;
  const points = result.states.filter((_, j) => j % 6 === 0);
  paths = points.map((s) => ({ s, b: pose(p, s).bodies }));
  const first = result.states[0],
    goal = t.controls.at(-1).goal;
  const requested = goal ? [{ ...first }, { ...first, ...goal }] : points;
  const stop = hit?.fromS ?? (goal ? 0 : duration);
  preview = { requested, stop };
  const boxes = [
    ...result.bounds,
    ...t.obstacles,
    ...pose(p, first).parts,
    ...(goal ? pose(p, { ...first, ...goal }).parts : []),
  ];
  extents = [0, 1, 2].map((k) => [
    Math.min(...boxes.map((b) => b.min[k])),
    Math.max(...boxes.map((b) => b.max[k])),
  ]);
  $('count').textContent = String(index + 1).padStart(2, '0') + ' / ' + tests.length + '   •   1 m grid';
  $('dims').textContent =
    [p.measures.length, p.measures.width, p.measures.height].map((n) => fixed(n, 2)).join(' × ') +
    ' m  ·  Synthetic';
  $('error').textContent = result.slices.length
    ? 'Bound +' + fixed(result.errorM * 1000, 2) + ' mm'
    : 'No accepted step';
  $('status').className = issue ? 'bad' : '';
  $('status').textContent = hit
    ? 'Contact at ' + fixed(hit.fromS, 2) + ' s  ·  ' + hit.part + ' / ' + hit.obstacle
    : issue
      ? 'Rejected  ·  ' + issue
      : t.dump
        ? 'Clear approach  ·  Bucket over bed at 6 s'
        : index === 0
          ? 'Feasible  ·  6.427 m radius  /  10.095 m per turn'
          : 'Feasible  ·  No contact in this fixture';
  $('status').onclick = () => {
    pause();
    time = hit?.fromS ?? duration;
    draw();
  };
  $('orbit').textContent = tilt ? 'Top view' : 'Orbit ↗';
  draw();
}
function draw() {
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = Math.min(devicePixelRatio, 2);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const mid = extents.map(([a, b]) => (a + b) / 2),
    span = extents.map(([a, b]) => b - a);
  const scale = tilt
    ? Math.min(w - 30, h - 44) / (Math.hypot(span[0], span[2]) + span[1] * 0.45)
    : Math.min((w - 44) / span[0], (h - 84) / span[2]);
  const C = Math.cos(theta),
    S = Math.sin(theta),
    T = Math.sin(tilt),
    U = Math.cos(tilt);
  function xy([x, y, z]) {
    x -= mid[0];
    z -= mid[2];
    y -= mid[1];
    return [
      w / 2 + scale * (x * C - z * S),
      h / 2 + 12 - scale * ((x * S + z * C) * U + y * T),
      y * U - (x * S + z * C) * T,
    ];
  }
  function line(points, color, size = 1, fill = null, dash = []) {
    if (!points.length) return;
    ctx.beginPath();
    for (const v of points) {
      const [x, y] = xy(v);
      ctx.lineTo(x, y);
    }
    if (fill) {
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      ctx.setLineDash(dash);
      ctx.stroke();
    }
  }
  function dot(v, r, color) {
    ctx.beginPath();
    ctx.arc(...xy(v).slice(0, 2), r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
  for (let i = -35; i <= 35; i++) {
    const col = i % 5 === 0 ? '#2c4950' : '#203e45';
    line(
      [
        [i, 0, -35],
        [i, 0, 35],
      ],
      col,
    );
    line(
      [
        [-35, 0, i],
        [35, 0, i],
      ],
      col,
    );
  }
  const states = result.states,
    k = Math.min(states.length - 1, Math.round((time / (duration || 1)) * (states.length - 1))),
    s = states[k];
  const rect = ({ min: a, max: b }) => [
    [a[0], 0, a[2]],
    [b[0], 0, a[2]],
    [b[0], 0, b[2]],
    [a[0], 0, b[2]],
  ];
  if (layers['Swept area']) {
    const key = [w, h, index, theta, tilt].join();
    if (maskKey !== key) {
      mask.width = canvas.width;
      mask.height = canvas.height;
      ink.setTransform(dpr, 0, 0, dpr, 0, 0);
      ink.fillStyle = '#4099d3';
      for (let i = 0; i < result.slices.length; i += 3)
        for (const box of result.slices[i].boxes) {
          if (box.layer === 'receive') continue;
          ink.beginPath();
          for (const v of rect(box)) {
            const [x, y] = xy(v);
            ink.lineTo(x, y);
          }
          ink.closePath();
          ink.fill();
        }
      maskKey = key;
    }
    ctx.globalAlpha = 0.31;
    ctx.drawImage(mask, 0, 0, w, h);
    ctx.globalAlpha = 1;
  }
  const track = (pts) => pts.map((a) => [a.xM, 0, a.zM]);
  if (layers.Requested) line(track(preview.requested), '#ebeee2', 1.7, null, [6, 5]);
  if (layers.Axles) {
    const path = paths.filter((a) => a.s.timeS <= preview.stop);
    for (const a of p.v.axles)
      for (const wheel of a.wheels)
        line(
          path.map((o) => o.b[wheel]),
          '#64e1c3',
          1.4,
        );
    line(track(path.map((o) => o.s)), '#5decc0', 1.3);
  }
  const center = turn(p, s);
  if (center && layers['Turn centre']) {
    const v = [center.xM, 0, center.zM];
    line([[s.xM, 0, s.zM], v], '#fbc074', 1.3, null, [4, 3]);
    dot(v, 5, '#ffb454');
  }
  const faces = [];
  function body(b, paint, ghost = false) {
    const { center, edges } = b;
    if (b.layer === 'receive') return;
    if (b.layer === 'support') {
      const ring = (side) =>
        Array.from({ length: 18 }, (_, i) =>
          center.map(
            (x, j) =>
              x +
              side * edges[0][j] +
              Math.sin((i * Math.PI) / 9) * edges[1][j] +
              Math.cos((i * Math.PI) / 9) * edges[2][j],
          ),
        );
      const l = ring(-1),
        r = ring(1);
      for (const pts of [l, r, ...l.map((a, i) => [a, r[i], r[(i + 1) % 18], l[(i + 1) % 18]])]) {
        faces.push({
          depth: pts.reduce((a, v) => a + xy(v)[2] / pts.length, 0),
          pts,
          fill: pts.length === 4 ? '#354851' : '#55737d',
          stroke: '#192f37',
        });
      }
      return;
    }
    const corners = Array.from({ length: 8 }, (_, i) =>
      center.map((v, j) => v + edges.reduce((n, e, r) => n + ((i >> r) & 1 ? 1 : -1) * e[j], 0)),
    );
    for (const [ids, factor] of [
      [[0, 1, 3, 2], 0.8],
      [[4, 5, 7, 6], 0.76],
      [[0, 1, 5, 4], 0.55],
      [[2, 3, 7, 6], 1],
      [[0, 2, 6, 4], 0.66],
      [[1, 3, 7, 5], 0.72],
    ]) {
      const pts = ids.map((i) => corners[i]);
      const depth = pts.reduce((a, v) => a + xy(v)[2] / 4, 0);
      faces.push({
        depth,
        pts,
        fill: ghost ? '#ffffff13' : 'rgb(' + paint.map((v) => Math.round(v * factor)).join(',') + ')',
        stroke: ghost ? '#ffffff88' : layers.Outlines ? '#102b32' : 'transparent',
      });
    }
  }
  function machine(profile, state, staticBody = false, ghost = false) {
    const geom = pose(profile, state);
    for (const b of geom.parts) {
      let paint =
        b.layer === 'support' || /Track|Sprocket|frame/.test(b.id)
          ? [67, 84, 92]
          : b.id === 'cab'
            ? [236, 243, 230]
            : staticBody
              ? [140, 181, 197]
              : b.id === 'floor'
                ? [163, 111, 52]
                : [255, 178, 66];
      if (hit && time + 0.01 >= hit.fromS && b.id === (staticBody ? hit.obstacle : hit.part))
        paint = [253, 95, 71];
      body(b, paint, ghost);
    }
  }
  if (t.truck) machine(profiles.front, start(profiles.front), true);
  else
    for (const b of t.obstacles) {
      const center = b.min.map((x, i) => (x + b.max[i]) / 2);
      body(
        {
          ...b,
          center,
          edges: center.map((x, i) => center.map((_, j) => (i === j ? Math.max(0.06, b.max[i] - x) : 0))),
        },
        [244, 102, 83],
      );
    }
  const goal = t.controls.at(-1).goal;
  if (goal && layers.Requested) machine(p, { ...states[0], ...goal }, false, true);
  machine(p, s);
  for (const f of faces.sort((a, b) => a.depth - b.depth)) line(f.pts, f.stroke, 0.9, f.fill);
  if (t.dump && time >= 5.6 && time < 7)
    for (let j = 0; j < 15; j++)
      dot(
        [0.35 * Math.sin(j * 7), 3 - 1.4 * ((time * 1.4 + j / 15) % 1), 1 + 0.75 * Math.cos(j * 8)],
        2,
        '#af7347',
      );
  if (hit) {
    const b = hit.box,
      o = t.obstacles.find((x) => x.id === hit.obstacle);
    const pt = b.min.map((x, i) => (Math.max(x, o.min[i]) + Math.min(b.max[i], o.max[i])) / 2);
    dot(pt, 8, '#f3503f');
    dot(pt, 3, 'white');
  }
  if (layers.Axles) {
    const { bodies } = pose(p, s);
    for (const a of p.v.axles) {
      const axle = a.wheels.map((id) => bodies[id]);
      line(axle, '#bfffe9', 1.6);
      for (const v of axle) dot(v, 2.6, '#73efcd');
    }
  }
  $('seek').value = (1000 * time) / (duration || 1);
  $('clock').textContent = fixed(time) + ' / ' + fixed(duration) + 's';
  const hinge = p.v.hinge ? s.steerRad : p.v.tow ? s.trailerRad - s.yawRad : 0;
  const values = [
    ['Speed', fixed(s.speedMps) + ' m/s'],
    ['Gear', s.mode === 'deployed' ? 'Lock' : s.gear === 1 ? 'FWD' : 'REV'],
    ['Yaw', fixed(s.yawRad / rad) + '°'],
    ['Steer', fixed((p.v.hinge ? 0 : s.steerRad) / rad) + '°'],
    ['Joint', fixed(hinge / rad) + '°'],
    ['Tool', fixed(s.toolRad / rad) + '°'],
  ];
  $('metrics').innerHTML = values
    .map(([key, v]) => '<div><small>' + key + '</small><b>' + v + '</b></div>')
    .join('');
}
function tick(now) {
  time = Math.min(duration, time + Math.min(0.08, (now - last) / 1000) * Number($('speed').value));
  last = now;
  draw();
  if (time >= duration) pause();
  else raf = requestAnimationFrame(tick);
}
$('play').onclick = () => {
  if (running) {
    pause();
    return;
  }
  if (time >= duration) time = 0;
  running = true;
  $('play').textContent = 'Pause';
  last = performance.now();
  raf = requestAnimationFrame(tick);
};
$('seek').oninput = (e) => {
  pause();
  time = (e.target.value / 1000) * duration;
  draw();
};
$('orbit').onclick = () => {
  tilt = tilt ? 0 : 0.92;
  theta = tilt ? -0.6 : 0;
  $('orbit').textContent = tilt ? 'Top view' : 'Orbit ↗';
  draw();
};
canvas.onpointerdown = (e) => {
  drag = [e.clientX, theta, e.clientY, tilt];
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
  if (drag && tilt) {
    theta = drag[1] + (e.clientX - drag[0]) * 0.012;
    tilt = Math.max(0.1, Math.min(1.5, drag[3] + (e.clientY - drag[2]) * 0.01));
    draw();
  }
};
canvas.onpointerup = canvas.onpointercancel = () => (drag = null);
$('back').onclick = () => load(index - 1);
$('next').onclick = () => load(index + 1);
$('cases').onchange = (e) => load(e.target.selectedIndex);
tests.forEach((t, i) => {
  $('cases').add(new Option(t.title));
  const b = document.createElement('button');
  b.innerHTML = t.title + '<span>' + (t.reason ? 'Block' : 'Clear') + '</span>';
  b.onclick = () => {
    load(i);
    scrollTo(0, 0);
  };
  $('list').append(b);
});
for (const label of Object.keys(layers)) {
  const b = document.createElement('button');
  b.textContent = label;
  b.setAttribute('aria-pressed', 'true');
  b.onclick = () => {
    layers[label] = !layers[label];
    b.setAttribute('aria-pressed', layers[label]);
    draw();
  };
  $('layers').append(b);
}
window.onresize = draw;
load(0);
