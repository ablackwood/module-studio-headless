import { add, analyzeFace, cross, distance, dot, length, mul, project, segmentsMeet, sub } from '../topology/geometry';

export type V3 = [number, number, number];
export type UV = [number, number];
export interface CleanupTriangle {
  vertices: [number, number, number];   // indices into positions, counter-clockwise seen from outside
  seed: number;                         // source-face key; same seed = same original planar face
  materialId?: string;
  cutWall: boolean;
  uvs: [UV, UV, UV];
  normals: [V3, V3, V3];                // unit source normal at each corner
}
export interface CleanupInput {
  positions: V3[]; triangles: CleanupTriangle[];
  representative?: number[];  // surviving vertex of every raw vertex after the weld; identity when absent
}
export interface CleanupOptions {
  tolerance: number; cosMerge: number; maxCorners: number; faceEpsilon: number;
  deadline?: number;  // performance.now() timestamp
}
export const CLEANUP_DEFAULTS: Omit<CleanupOptions, 'faceEpsilon'> = { tolerance: 1e-3, cosMerge: Math.cos(Math.PI / 180), maxCorners: 256 };
export class CleanupAbort extends Error {}
export const checkDeadline = (deadline: number | undefined) => {
  if (deadline !== undefined && performance.now() > deadline) throw new CleanupAbort('cleanup time budget exceeded');
};
export interface CleanupRegion {
  triangles: number[];        // ascending triangle indices
  seeds: number[][];          // seed components (each an ascending triangle-index list) merged into this region
  normal: V3; offset: number; // plane n·x = offset, |n| = 1, area-weighted
  area: number; materialId?: string; cutWall: boolean;
  uvTriangle: number;         // largest triangle of the largest-area seed component
}
export interface CleanupFace {
  vertices: number[];          // indices into CleanupResult.positions, counter-clockwise from outside
  normal: V3;                  // region plane normal
  materialId?: string;
  cutWall: boolean;
  uvs?: UV[];                  // present iff !cutWall, one per vertex
  normals?: V3[];              // only for one-seed regions: each corner's normal in that seed's lowest-index triangle using it; else use `normal`
}
export interface CleanupResult { positions: V3[]; faces: CleanupFace[]; maxDisplacement: number }

const SIN_MIN = 1e-3, FLATTEN_ROUNDS = 4, POLYGONIZE_ROUNDS = 8;
interface PlaneSum { cross: V3; moment: V3; weight: number }
interface TriangleData { areas: number[]; sums: PlaneSum[] }

function find(parent: number[], v: number): number {
  while (parent[v] !== v) v = parent[v] = parent[parent[v]];
  return v;
}

export function weldVertices(input: CleanupInput, tolerance: number): CleanupInput & { representative: number[] } {
  const { positions } = input, parent = positions.map((_, i) => i), members = positions.map((_, i) => [i]);
  for (const t of input.triangles) for (let i = 0; i < 3; i++) {
    const a = t.vertices[i], b = t.vertices[(i + 1) % 3];
    if (distance(positions[a], positions[b]) >= tolerance) continue;
    const ra = find(parent, a), rb = find(parent, b), rep = Math.min(ra, rb), other = Math.max(ra, rb);
    if (ra === rb || members[other].some(v => distance(positions[v], positions[rep]) > tolerance)) continue;
    parent[other] = rep; members[rep].push(...members[other]); members[other] = [];
  }
  const remapped = input.triangles.map(t => ({ ...t, vertices: t.vertices.map(v => find(parent, v)) as CleanupTriangle['vertices'] }))
    .filter(({ vertices: [a, b, c] }) => a !== b && b !== c && c !== a);
  const unpaired = new Map<string, { index: number; even: boolean }[]>(), dropped = new Set<number>();
  remapped.forEach(({ vertices: [a, b, c] }, index) => {
    const [x, y] = a < b && a < c ? [b, c] : b < c ? [c, a] : [a, b], even = x < y;
    const key = [a, b, c].sort((p, q) => p - q).join(), list = unpaired.get(key) ?? [];
    const match = list.findIndex(entry => entry.even !== even);
    if (match < 0) { list.push({ index, even }); unpaired.set(key, list); return; }
    dropped.add(list[match].index).add(index); list.splice(match, 1);
  });
  const triangles = remapped.filter((_, i) => !dropped.has(i)), directed = new Set<number>(), n = positions.length;
  // Unique directed edges also bound every undirected edge to at most two triangles.
  for (const { vertices } of triangles) for (let i = 0; i < 3; i++) {
    const key = vertices[i] * n + vertices[(i + 1) % 3];
    if (directed.has(key)) throw new CleanupAbort('Weld produced a nonmanifold edge');
    directed.add(key);
  }
  return { positions, triangles, representative: positions.map((_, i) => find(parent, input.representative?.[i] ?? i)) };
}

function triangleData({ positions, triangles }: CleanupInput): TriangleData {
  const crosses = triangles.map(({ vertices: [a, b, c] }) => cross(sub(positions[b], positions[a]), sub(positions[c], positions[a])));
  const areas = crosses.map(c => length(c) / 2);
  const sums = triangles.map(({ vertices: [a, b, c] }, i) => ({ cross: crosses[i], weight: areas[i],
    moment: mul(add(add(positions[a], positions[b]), positions[c]), areas[i] / 3) }));
  return { areas, sums };
}
const addSums = (a: PlaneSum, b: PlaneSum): PlaneSum =>
  ({ cross: add(a.cross, b.cross), moment: add(a.moment, b.moment), weight: a.weight + b.weight });
function plane(sum: PlaneSum): { normal: V3; offset: number } {
  const size = length(sum.cross);
  if (!(size > 0) || !(sum.weight > 0)) throw new CleanupAbort('Region has no area');
  const normal = sum.cross.map(c => c / size) as V3;
  return { normal, offset: dot(normal, sum.moment) / sum.weight };
}
function sumOf(data: TriangleData, triangles: number[]): PlaneSum {
  return triangles.reduce((sum, t) => addSums(sum, data.sums[t]), { cross: [0, 0, 0], moment: [0, 0, 0], weight: 0 });
}
function makeRegion(input: CleanupInput, data: TriangleData, seedList: number[][]): CleanupRegion {
  const seeds = [...seedList].sort((a, b) => a[0] - b[0]), triangles = seeds.flat().sort((a, b) => a - b);
  const seedArea = seeds.map(s => s.reduce((area, t) => area + data.areas[t], 0));
  const largest = seeds[seedArea.reduce((best, area, i) => area > seedArea[best] ? i : best, 0)];
  const { materialId, cutWall } = input.triangles[triangles[0]];
  return { triangles, seeds, ...plane(sumOf(data, triangles)), area: triangles.reduce((area, t) => area + data.areas[t], 0),
    ...(materialId === undefined ? {} : { materialId }), cutWall,
    uvTriangle: largest.reduce((best, t) => data.areas[t] > data.areas[best] ? t : best, largest[0]) };
}
const byFirstTriangle = (a: CleanupRegion, b: CleanupRegion) => a.triangles[0] - b.triangles[0];

export function buildRegions(input: CleanupInput, options: CleanupOptions): CleanupRegion[] {
  const { positions, triangles } = input, data = triangleData(input), n = positions.length;
  const edges = new Map<number, number[]>();
  triangles.forEach(({ vertices }, t) => { for (let i = 0; i < 3; i++) {
    const a = vertices[i], b = vertices[(i + 1) % 3], key = Math.min(a, b) * n + Math.max(a, b);
    const list = edges.get(key); if (list) list.push(t); else edges.set(key, [t]);
  } });
  const parent = triangles.map((_, i) => i), compatible = (a: CleanupTriangle, b: CleanupTriangle) =>
    a.seed === b.seed && a.materialId === b.materialId && a.cutWall === b.cutWall;
  for (const list of edges.values()) for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (!compatible(triangles[list[i]], triangles[list[j]])) continue;
    const ra = find(parent, list[i]), rb = find(parent, list[j]);
    parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  const components: number[][] = [], componentOf: number[] = [], rootComponent = new Map<number, number>();
  triangles.forEach((_, t) => {
    const root = find(parent, t);
    if (!rootComponent.has(root)) { rootComponent.set(root, components.length); components.push([]); }
    componentOf[t] = rootComponent.get(root)!; components[componentOf[t]].push(t);
  });
  const neighbors = components.map(() => new Set<number>());
  for (const list of edges.values()) for (const a of list) for (const b of list)
    if (componentOf[a] !== componentOf[b]) neighbors[componentOf[a]].add(componentOf[b]);
  const sums = components.map(c => sumOf(data, c)), areas = components.map(c => c.reduce((area, t) => area + data.areas[t], 0));
  const normals = sums.map(sum => plane(sum).normal);
  const vertices = components.map(c => [...new Set(c.flatMap(t => triangles[t].vertices))]);
  const order = components.map((_, i) => i).sort((a, b) => areas[b] - areas[a] || components[a][0] - components[b][0]);
  const rank: number[] = []; order.forEach((c, i) => { rank[c] = i; });
  const absorbed = components.map(() => false), groups: number[][] = [];
  for (const start of order) {
    if (absorbed[start]) continue;
    checkDeadline(options.deadline);
    absorbed[start] = true;
    const group = [start], first = triangles[components[start][0]];
    let sum = sums[start];
    for (;;) {
      const candidates = [...new Set(group.flatMap(g => [...neighbors[g]]))].filter(c => !absorbed[c]).sort((a, b) => rank[a] - rank[b]);
      const { normal } = plane(sum), next = candidates.find(c => {
        const other = triangles[components[c][0]];
        if (other.materialId !== first.materialId || other.cutWall !== first.cutWall || dot(normal, normals[c]) < options.cosMerge) return false;
        const union = plane(addSums(sum, sums[c]));
        return [...group, c].every(g => vertices[g].every(v => Math.abs(dot(union.normal, positions[v]) - union.offset) <= options.tolerance));
      });
      if (next === undefined) break;
      absorbed[next] = true; group.push(next); sum = addSums(sum, sums[next]);
    }
    groups.push(group);
  }
  return groups.map(group => makeRegion(input, data, group.map(c => components[c]))).sort(byFirstTriangle);
}

function solve(matrix: number[][], rhs: number[]): number[] {
  const k = rhs.length, m = matrix.map((row, i) => [...row, rhs[i]]);
  for (let c = 0; c < k; c++) {
    let pivot = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(m[r][c]) > Math.abs(m[pivot][c])) pivot = r;
    [m[c], m[pivot]] = [m[pivot], m[c]];
    for (let r = c + 1; r < k; r++) { const f = m[r][c] / m[c][c]; for (let j = c; j <= k; j++) m[r][j] -= f * m[c][j]; }
  }
  const x = new Array<number>(k).fill(0);
  for (let c = k - 1; c >= 0; c--) {
    let s = m[c][k];
    for (let j = c + 1; j < k; j++) s -= m[c][j] * x[j];
    x[c] = s / m[c][c];
  }
  return x;
}
function projectOntoPlanes(p: V3, planes: CleanupRegion[]): V3 {
  const lambda = solve(planes.map(a => planes.map(b => dot(a.normal, b.normal))), planes.map(a => dot(a.normal, p) - a.offset));
  return planes.reduce((x, { normal }, i) => sub(x, mul(normal, lambda[i])), p);
}

function flattenOnce(input: CleanupInput, regions: CleanupRegion[], options: CleanupOptions) {
  const { positions, triangles } = input, incident = positions.map((): number[] => []);
  regions.forEach((region, r) => { for (const t of region.triangles) for (const v of triangles[t].vertices) {
    const list = incident[v]; if (list[list.length - 1] !== r) list.push(r);
  } });
  const raw = positions.map((): number[] => []);
  positions.forEach((_, i) => raw[input.representative?.[i] ?? i].push(i));
  const result = positions.map((p): V3 => [...p]), marked = new Set<number>();
  let maxDisplacement = 0;
  incident.forEach((list, v) => {
    if (!list.length) return;
    // Descending area makes the near-parallel skip also keep the larger region of any parallel duplicate.
    const chosen: CleanupRegion[] = [];
    for (const r of [...list].sort((a, b) => regions[b].area - regions[a].area || a - b)) {
      if (chosen.length === 3) break;
      const { normal } = regions[r];
      if (chosen.some(c => length(cross(c.normal, normal)) < SIN_MIN)) continue;
      if (chosen.length === 2) {
        const axis = cross(chosen[0].normal, chosen[1].normal);
        if (Math.abs(dot(normal, axis)) / length(axis) < SIN_MIN) continue;
      }
      chosen.push(regions[r]);
    }
    const x = projectOntoPlanes(positions[v], chosen), displacement = Math.max(...raw[v].map(i => distance(x, positions[i])));
    result[v] = x; maxDisplacement = Math.max(maxDisplacement, displacement);
    if (!(displacement > options.tolerance || list.some(r => Math.abs(dot(regions[r].normal, x) - regions[r].offset) > options.faceEpsilon * .25))) return;
    const merged = list.filter(r => regions[r].seeds.length > 1);
    // A source face the kernel bent so that flattening moves a vertex beyond tolerance falls back to its own triangles, which are planar.
    const bent = () => list.filter(r => regions[r].triangles.length > 1 &&
      Math.abs(dot(regions[r].normal, positions[v]) - regions[r].offset) > options.faceEpsilon * .25);
    for (const r of merged.length ? merged : displacement > options.tolerance ? bent() : []) marked.add(r);
  });
  return { positions: result, maxDisplacement, marked };
}

export function flattenRegions(input: CleanupInput, regions: CleanupRegion[], options: CleanupOptions):
  { positions: V3[]; regions: CleanupRegion[]; maxDisplacement: number } {
  let data: TriangleData | undefined;
  for (let round = 1; ; round++) {
    checkDeadline(options.deadline);
    const { positions, maxDisplacement, marked } = flattenOnce(input, regions, options);
    if (!marked.size || round === FLATTEN_ROUNDS) return { positions, regions, maxDisplacement };
    const split = data ??= triangleData(input);
    regions = regions.flatMap((region, r) => !marked.has(r) ? [region] : region.seeds.length > 1 ? region.seeds.map(seed => makeRegion(input, split, [seed]))
      : region.triangles.map(t => makeRegion(input, split, [[t]]))).sort(byFirstTriangle);
  }
}

interface Disk { region: number; triangles: number[]; loop: number[] }
interface Loop { disk: number; vertices: number[] }
interface SplitContext { positions: V3[]; normal: V3; eps: number; edges: Set<number>; added: number[]; n: number; deadline?: number }
const undirected = (a: number, b: number, n: number) => Math.min(a, b) * n + Math.max(a, b);

function partitionDisks({ positions, triangles }: CleanupInput, regions: CleanupRegion[], maxCorners: number): Disk[] {
  const n = positions.length, across = new Map<number, number>(), regionOf: number[] = [], assigned = new Set<number>(), disks: Disk[] = [];
  triangles.forEach(({ vertices: v }, t) => { for (let i = 0; i < 3; i++) across.set(v[i] * n + v[(i + 1) % 3], t); });
  regions.forEach((region, r) => { for (const t of region.triangles) regionOf[t] = r; });
  regions.forEach((region, r) => { for (const seed of region.triangles) {
    if (assigned.has(seed)) continue;
    const members: number[] = [], edges = new Set<number>(), vertices = new Set<number>(), frontier = new Set<number>();
    const take = (t: number) => {
      assigned.add(t); frontier.delete(t); members.push(t);
      const v = triangles[t].vertices;
      for (let i = 0; i < 3; i++) {
        const a = v[i], b = v[(i + 1) % 3], other = across.get(b * n + a);
        edges.add(a * n + b); vertices.add(a);
        if (other !== undefined && regionOf[other] === r && !assigned.has(other)) frontier.add(other);
      }
    };
    take(seed);
    for (let corners = 3; ;) {
      let best = -1, delta = 0;
      for (const t of frontier) {
        if (best >= 0 && t > best) continue;
        const v = triangles[t].vertices, shared = [0, 1, 2].filter(i => edges.has(v[(i + 1) % 3] * n + v[i]));
        const d = shared.length === 2 ? -1 : shared.length === 1 && !vertices.has(v[(shared[0] + 2) % 3]) ? 1 : 0;
        if (d && corners + d <= maxCorners) { best = t; delta = d; }
      }
      if (best < 0) break;
      take(best); corners += delta;
    }
    const next = new Map<number, number>();
    for (const t of members) { const v = triangles[t].vertices; for (let i = 0; i < 3; i++)
      if (!edges.has(v[(i + 1) % 3] * n + v[i])) next.set(v[i], v[(i + 1) % 3]); }
    const start = Math.min(...next.keys()), loop = [start];
    for (let v = next.get(start); v !== undefined && v !== start && loop.length <= next.size; v = next.get(v)) loop.push(v);
    if (loop.length !== next.size || next.get(loop[loop.length - 1]) !== start) throw new CleanupAbort('Disk boundary is not a single loop');
    disks.push({ region: r, triangles: members.sort((a, b) => a - b), loop });
  } });
  return disks;
}

function segmentDistance(p: V3, a: V3, b: V3): number {
  const ab = sub(b, a), squared = dot(ab, ab), t = squared > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / squared)) : 0;
  return distance(p, add(a, mul(ab, t)));
}
function douglasPeucker(points: V3[], tolerance: number): boolean[] {
  const keep = points.map((_, i) => i === 0 || i === points.length - 1), stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    let best = -1, far = tolerance;
    for (let i = lo + 1; i < hi; i++) { const d = segmentDistance(points[i], points[lo], points[hi]); if (d > far) { far = d; best = i; } }
    if (best >= 0) { keep[best] = true; stack.push([lo, best], [best, hi]); }
  }
  return keep;
}

/** Removes straight-chain vertices shared by exactly two loops; returns the vertices each disk lost. */
function simplifyChains(loops: Loop[], positions: V3[], pinned: Set<number>, edges: Set<number>, tolerance: number): Map<number, Set<number>> {
  const n = positions.length, incident = new Map<number, number[]>(), lost = new Map<number, Set<number>>();
  loops.forEach(({ vertices }, l) => { for (const v of vertices) { const list = incident.get(v); if (list) list.push(l); else incident.set(v, [l]); } });
  const partner = (l: number, i: number): number => {
    const loop = loops[l].vertices, v = loop[i], list = incident.get(v)!;
    if (pinned.has(v) || list.length !== 2) return -1;
    const other = list[0] === l ? list[1] : list[0], o = loops[other].vertices, j = o.indexOf(v), m = loop.length, k = o.length;
    return o[(j + 1) % k] === loop[(i + m - 1) % m] && o[(j + k - 1) % k] === loop[(i + 1) % m] ? other : -1;
  };
  loops.forEach((entry, l) => {
    const loop = entry.vertices, m = loop.length, partners = loop.map((_, i) => partner(l, i)), anchor = partners.indexOf(-1);
    if (anchor < 0) return;
    const runs: { other: number; chain: number[] }[] = [];
    let chain = [loop[anchor]];
    for (let s = 1; s <= m; s++) {
      const i = (anchor + s) % m;
      chain.push(loop[i]);
      if (partners[i] >= 0) continue;
      const other = partners[(anchor + s - chain.length + 2 + m) % m];
      if (chain.length > 2 && other > l) runs.push({ other, chain });
      chain = [loop[i]];
    }
    for (const { other, chain } of runs) {
      const keep = douglasPeucker(chain.map(v => positions[v]), tolerance);
      for (let from = 0, i = 1; i < chain.length; i++) {
        if (!keep[i]) continue;
        const dropped = chain.slice(from + 1, i), u = chain[from], w = chain[i], a = loops[l], b = loops[other];
        from = i;
        if (!dropped.length || u === w || edges.has(undirected(u, w, n)) ||
          a.vertices.length - dropped.length < 3 || b.vertices.length - dropped.length < 3) continue;
        const gone = new Set(dropped), path = [u, ...dropped, w];
        a.vertices = a.vertices.filter(v => !gone.has(v)); b.vertices = b.vertices.filter(v => !gone.has(v));
        for (let k = 1; k < path.length; k++) edges.delete(undirected(path[k - 1], path[k], n));
        edges.add(undirected(u, w, n));
        for (const { disk } of [a, b]) { const set = lost.get(disk) ?? new Set<number>(); dropped.forEach(v => set.add(v)); lost.set(disk, set); }
      }
    }
  });
  return lost;
}

function faceError(points: V3[], normal: V3, eps: number): string | undefined {
  try { return dot(analyzeFace(points, eps).normal, normal) > 0 ? undefined : 'Face is inverted.'; }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}
/** Repeats analyzeFace's own test of the closing edge (last → first) against the other edges: true means analyzeFace throws. */
function closingEdgeMeets(points: V3[], eps: number): boolean {
  const m = points.length, origin = points[0];
  let areaVector: V3 = [0, 0, 0];
  for (let i = 0; i < m; i++) areaVector = add(areaVector, cross(sub(points[i], origin), sub(points[(i + 1) % m], origin)));
  const normal = mul(areaVector, 1 / length(areaVector)), [x, y, z] = normal.map(Math.abs);
  const projected = points.map(p => project(sub(p, origin), x >= y && x >= z ? 0 : y >= z ? 1 : 2));
  for (let i = 1; i < m - 2; i++) if (segmentsMeet(projected[i], projected[i + 1], projected[m - 1], projected[0], eps)) return true;
  return false;
}
const collinearError = (message: string | undefined) => !!message?.startsWith('Collinear');
function corner(points: V3[], i: number): { u: V3; w: V3 } {
  const m = points.length, c = points[i];
  return { u: sub(points[(i + m - 1) % m], c), w: sub(points[(i + 1) % m], c) };
}
function flatCorner(points: V3[], i: number, eps: number): boolean {
  const { u, w } = corner(points, i);
  return length(cross(u, w)) <= eps * Math.max(length(u), length(w));
}
function angleAt(previous: V3, c: V3, next: V3, normal: V3): number {
  const u = sub(previous, c), w = sub(next, c), angle = Math.atan2(dot(normal, cross(w, u)), dot(w, u));
  return angle < 0 ? angle + 2 * Math.PI : angle;
}
/** Diagonals (i, j) that pass `keep`, best first: largest smallest corner angle over both halves, then lowest vertex indices. */
function rankDiagonals(loop: number[], positions: V3[], normal: V3, keep: (i: number, j: number) => boolean): [number, number][] {
  const m = loop.length, p = loop.map(v => positions[v]), ranked: { i: number; j: number; score: number; low: number; high: number }[] = [];
  const angles = p.map((c, k) => angleAt(p[(k + m - 1) % m], c, p[(k + 1) % m], normal));
  // The halves keep every corner except i and j with its loop neighbours, so only the four end corners change angle.
  const smallest = angles.map((_, k) => k).sort((a, b) => angles[a] - angles[b]).slice(0, 3);
  for (let i = 0; i < m; i++) for (let j = i + 2; j < (i === 0 ? m - 1 : m); j++) {
    if (!keep(i, j)) continue;
    const score = Math.round(Math.min(angles[smallest.find(k => k !== i && k !== j)!],
      angleAt(p[j], p[i], p[i + 1], normal), angleAt(p[j - 1], p[j], p[i], normal),
      angleAt(p[i], p[j], p[(j + 1) % m], normal), angleAt(p[(i + m - 1) % m], p[i], p[j], normal)) * 1e9);
    ranked.push({ i, j, score, low: Math.min(loop[i], loop[j]), high: Math.max(loop[i], loop[j]) });
  }
  // Loops never repeat a vertex, so (low, high) is unique and the order is total.
  return ranked.sort((a, b) => b.score - a.score || a.low - b.low || a.high - b.high).map(({ i, j }) => [i, j]);
}
const halvesOf = (loop: number[], i: number, j: number) => [loop.slice(i, j + 1), [...loop.slice(j), ...loop.slice(0, i + 1)]];
// A half may keep straight T-junction corners, which the recursion then splits away.
function acceptable(points: V3[], normal: V3, eps: number): boolean {
  const error = faceError(points, normal, eps);
  if (!error) return true;
  if (!collinearError(error)) return false;
  const kept = points.filter((_, i) => { const { u, w } = corner(points, i); return !(flatCorner(points, i, eps) && dot(u, w) < 0); });
  return kept.length >= 3 && kept.length < points.length && !faceError(kept, normal, eps);
}
function splitLoop(loop: number[], ctx: SplitContext): number[][] | undefined {
  checkDeadline(ctx.deadline);
  const points = loop.map(v => ctx.positions[v]), error = faceError(points, ctx.normal, ctx.eps);
  if (!error) return [loop];
  const failing = collinearError(error) ? points.findIndex((_, i) => flatCorner(points, i, ctx.eps)) : -1;
  const passes = failing < 0 ? [() => true] : [(i: number, j: number) => i === failing || j === failing, (i: number, j: number) => i !== failing && j !== failing];
  for (const pass of passes) {
    const ranked = rankDiagonals(loop, ctx.positions, ctx.normal, (i, j) => pass(i, j) && !ctx.edges.has(undirected(loop[i], loop[j], ctx.n)));
    for (const [i, j] of ranked) {
      checkDeadline(ctx.deadline);
      const halves = halvesOf(loop, i, j), sides = halves.map(h => h.map(v => ctx.positions[v]));
      // Without a flat corner analyzeFace cannot fail as collinear first, so a meeting closing edge rejects the half.
      if (sides.some(p => !p.some((_, k) => flatCorner(p, k, ctx.eps)) && closingEdgeMeets(p, ctx.eps))) continue;
      if (!sides.every(p => acceptable(p, ctx.normal, ctx.eps))) continue;
      const mark = ctx.added.length, edge = undirected(loop[i], loop[j], ctx.n);
      ctx.edges.add(edge); ctx.added.push(edge);
      const first = splitLoop(halves[0], ctx), second = first && splitLoop(halves[1], ctx);
      if (first && second) return [...first, ...second];
      for (const key of ctx.added.splice(mark)) ctx.edges.delete(key);
      return undefined;
    }
  }
  return undefined;
}

const hasEdge = (loop: number[], a: number, b: number) => loop.some((v, i) => {
  const w = loop[(i + 1) % loop.length]; return (v === a && w === b) || (v === b && w === a);
});
function pairConflict(a: number[], b: number[]): number[] | undefined {
  const common = a.filter(v => b.includes(v));
  return common.length > 2 || (common.length === 2 && !(hasEdge(a, common[0], common[1]) && hasEdge(b, common[0], common[1]))) ? common : undefined;
}
function separate(loop: number[], common: Set<number>, normal: V3, { positions, eps, edges, n, deadline }: Omit<SplitContext, 'normal' | 'added'>): number[][] | undefined {
  const before = [0];
  loop.forEach((v, k) => before.push(before[k] + (common.has(v) ? 1 : 0)));
  // i and j are not common, so the first half holds before[j] - before[i] common vertices and the second the rest.
  const ranked = rankDiagonals(loop, positions, normal, (i, j) => !common.has(loop[i]) && !common.has(loop[j]) &&
    !edges.has(undirected(loop[i], loop[j], n)) && before[j] > before[i] && before[loop.length] > before[j] - before[i]);
  for (const [i, j] of ranked) {
    checkDeadline(deadline);
    const halves = halvesOf(loop, i, j), points = halves.map(h => h.map(v => positions[v]));
    if (!points.some(p => closingEdgeMeets(p, eps)) && !points.some(p => faceError(p, normal, eps))) return halves;
  }
  return undefined;
}
/** The mesh validator lets two faces share one vertex or one complete edge of both only. */
function separateFaces(faces: { disk: number; vertices: number[] }[], normalOf: (disk: number) => V3, ctx: Omit<SplitContext, 'normal' | 'added'>): void {
  for (let guard = faces.reduce((sum, face) => sum + face.vertices.length, 0); ; guard--) {
    checkDeadline(ctx.deadline);
    const incident = new Map<number, number[]>();
    faces.forEach(({ vertices }, f) => { for (const v of vertices) { const list = incident.get(v); if (list) list.push(f); else incident.set(v, [f]); } });
    let conflict: { pair: [number, number]; common: number[] } | undefined;
    for (let f = 0; f < faces.length && !conflict; f++) for (const g of new Set(faces[f].vertices.flatMap(v => incident.get(v)!))) {
      const common = g > f ? pairConflict(faces[f].vertices, faces[g].vertices) : undefined;
      if (common) { conflict = { pair: [f, g], common }; break; }
    }
    if (!conflict) return;
    if (guard <= 0) throw new CleanupAbort('Face pair separation did not converge');
    const common = new Set(conflict.common);
    let target = -1, halves: number[][] | undefined;
    for (const f of conflict.pair) if ((halves = separate(faces[f].vertices, common, normalOf(faces[f].disk), ctx))) { target = f; break; }
    if (!halves) throw new CleanupAbort('Faces share more than one edge');
    const [first, second] = halves;
    ctx.edges.add(undirected(first[0], first[first.length - 1], ctx.n));
    faces.splice(target, 1, { disk: faces[target].disk, vertices: first }, { disk: faces[target].disk, vertices: second });
  }
}

function uvMap({ positions, triangles }: CleanupInput, triangle: number): (p: V3) => UV {
  const { vertices: [ia, ib, ic], uvs: [ua, ub, uc] } = triangles[triangle], a = positions[ia];
  const e1 = sub(positions[ib], a), e2 = sub(positions[ic], a), g11 = dot(e1, e1), g12 = dot(e1, e2), g22 = dot(e2, e2), det = g11 * g22 - g12 * g12;
  if (!(det > 0)) throw new CleanupAbort('UV triangle has no area');
  return p => {
    const d = sub(p, a), r1 = dot(d, e1), r2 = dot(d, e2), s = (g22 * r1 - g12 * r2) / det, t = (g11 * r2 - g12 * r1) / det;
    return [ua[0] + s * (ub[0] - ua[0]) + t * (uc[0] - ua[0]), ua[1] + s * (ub[1] - ua[1]) + t * (uc[1] - ua[1])];
  };
}

export function polygonizeRegions(input: CleanupInput, positions: V3[], regions: CleanupRegion[], options: CleanupOptions): CleanupFace[] {
  const n = positions.length, eps = options.faceEpsilon * .5, disks = partitionDisks(input, regions, options.maxCorners);
  const maps = regions.map(region => region.cutWall ? undefined : uvMap(input, region.uvTriangle));
  const fallback = new Set<number>(), pinned = new Set<number>();
  for (let round = 0; round < POLYGONIZE_ROUNDS; round++) {
    checkDeadline(options.deadline);
    const loops: Loop[] = disks.flatMap(({ triangles, loop }, disk) => fallback.has(disk)
      ? triangles.map(t => ({ disk, vertices: [...input.triangles[t].vertices] })) : [{ disk, vertices: [...loop] }]);
    const edges = new Set<number>();
    for (const { vertices } of loops) vertices.forEach((v, i) => edges.add(undirected(v, vertices[(i + 1) % vertices.length], n)));
    const lost = simplifyChains(loops, positions, pinned, edges, options.tolerance), failed = new Set<number>();
    const pieces = loops.map(({ disk, vertices }) => {
      const { normal } = regions[disks[disk].region];
      if (!fallback.has(disk)) return splitLoop(vertices, { positions, normal, eps, edges, added: [], n, deadline: options.deadline }) ?? (failed.add(disk), []);
      if (faceError(vertices.map(v => positions[v]), normal, eps)) throw new CleanupAbort('Fallback triangle is degenerate');
      return [vertices];
    });
    if (!failed.size) {
      const faces = loops.flatMap(({ disk }, l) => pieces[l].map(vertices => ({ disk, vertices })));
      separateFaces(faces, disk => regions[disks[disk].region].normal, { positions, eps, edges, n, deadline: options.deadline });
      const smooth = new Map<number, Map<number, V3>>();
      const sourceNormals = (r: number, vertices: number[]): V3[] | undefined => {
        if (regions[r].seeds.length !== 1) return undefined;
        let at = smooth.get(r);
        if (!at) {
          smooth.set(r, at = new Map());
          for (const t of regions[r].seeds[0]) input.triangles[t].vertices.forEach((v, k) => { if (!at!.has(v)) at!.set(v, input.triangles[t].normals[k]); });
        }
        return vertices.every(v => at!.has(v)) ? vertices.map(v => [...at!.get(v)!] as V3) : undefined;
      };
      return faces.map(({ disk, vertices }): CleanupFace => {
        const r = disks[disk].region, region = regions[r], map = maps[r], normals = sourceNormals(r, vertices);
        return { vertices, normal: [...region.normal], ...(region.materialId === undefined ? {} : { materialId: region.materialId }),
          cutWall: region.cutWall, ...(map ? { uvs: vertices.map(v => map(positions[v])) } : {}), ...(normals ? { normals } : {}) };
      });
    }
    for (const disk of failed) { fallback.add(disk); for (const v of lost.get(disk) ?? []) pinned.add(v); }
  }
  throw new CleanupAbort('polygonize did not converge');
}

export function cleanupTriangleMesh(input: CleanupInput, options: Partial<Omit<CleanupOptions, 'faceEpsilon'>> & { faceEpsilon: number }): CleanupResult {
  const merged: CleanupOptions = { ...CLEANUP_DEFAULTS, ...options };
  // The welded mesh carries `representative`, which flattenRegions needs to bound every raw vertex's displacement.
  const welded = weldVertices(input, merged.tolerance), flat = flattenRegions(welded, buildRegions(welded, merged), merged);
  if (flat.maxDisplacement > merged.tolerance) throw new CleanupAbort('displacement exceeds tolerance');
  const faces = polygonizeRegions(welded, flat.positions, flat.regions, merged), index = new Map<number, number>(), positions: V3[] = [];
  for (const face of faces) face.vertices = face.vertices.map(v => {
    let i = index.get(v);
    if (i === undefined) { index.set(v, i = positions.length); positions.push(flat.positions[v]); }
    return i;
  });
  return { positions, faces, maxDisplacement: flat.maxDisplacement };
}
