import { round, type Intent } from './schema';
export function mountingPlate(p: Extract<Intent, { type: 'plate' }>) {
  const [plateWidth, plateHeight, thickness] = p.mm;
  const { bore, pitch, name } = p;
  if (pitch + bore >= plateWidth || bore >= plateHeight || pitch <= bore)
    throw Error('Hole pair needs positive edge and web clearance');
  return {
    name,
    mm: { plateWidth, plateHeight, thickness, pitch, bore },
    derive: { halfPitch: 'pitch / 2' },
    size: ['plateWidth', 'plateHeight', 'thickness'],
    holes: [
      ['left', '-halfPitch', '0 mm', 'bore'],
      ['right', 'halfPitch', '0 mm', 'bore'],
    ],
  };
}
export function pallet(p: Extract<Intent, { type: 'pallet' }>, corrections?: string[]) {
  const {
    width: w,
    depth: d,
    runner: [r, h],
    boards,
    deck,
    cargo: [x, y, z],
    count,
    gap,
  } = p;
  const maxCols = Math.floor((w + gap) / (x + gap) + 1e-9),
    maxRows = Math.floor((d + gap) / (z + gap) + 1e-9);
  let [cols, rows] = p.grid ?? [maxCols, maxRows];
  if (corrections && (cols > maxCols || rows > maxRows) && maxCols && maxRows) {
    cols = Math.min(cols, maxCols);
    rows = Math.min(rows, maxRows);
    corrections.push('Grid limited to ' + cols + ' x ' + rows + ' with all cargo retained');
  }
  if (cols > maxCols || rows > maxRows) throw Error('Grid exceeds deck');
  const span = round(w - r - 2 * p.inset);
  if (!cols || !rows || span < r * (p.runners - 1) - 1e-9) throw Error('Cargo or runners do not fit');
  const dx = round(x + gap),
    dz = round(z + gap);
  const strip = round(d / boards);
  return {
    name: p.name ?? 'pallet',
    nodes: [
      {
        id: 'runner',
        size: [r, h, d],
        at: [0, h / 2, 0],
        color: p.finishes?.runner ?? '#815734',
        spread: ['x', p.runners, span],
      },
      {
        id: 'deck',
        size: [w, deck, strip],
        at: [0, round(h + deck / 2), 0],
        color: p.finishes?.deck ?? '#c09259',
        spread: ['z', boards, round(d - strip)],
      },
      {
        id: 'brick',
        size: p.cargo,
        at: [round((-(cols - 1) * dx) / 2), round(h + deck + y / 2), round((-(rows - 1) * dz) / 2)],
        grid: { count: [cols, rows, Math.ceil(count / (cols * rows))], step: [dx, y, dz], take: count },
        color: p.finishes?.cargo ?? { palette: ['#be613d', '#a64730', '#d17551'], index: 'x+z+2*y' },
      },
    ],
  };
}
