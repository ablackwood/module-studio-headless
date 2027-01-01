import type { Declaration } from './schema';
export function fixture(model: Declaration['model'] = 'front', width = 2.4) {
  const v: Declaration = {
    model,
    referenceM: [0, 0, -1],
    toleranceM: 0.001,
    rationale: 'Synthetic game example, no manufacturer ratings',
    axles: [],
    layers: {},
    limits: {
      forwardMps: 6,
      reverseMps: 3,
      accelMps2: 2,
      brakeMps2: 3,
      lateralMps2: 4,
      steerDeg: 35,
      rateDegS: 25,
      wheelDeg: 45,
      wheelRateDegS: 45,
      restSteer: true,
    },
  };
  const nodes: Record<string, unknown>[] = [];
  function joint(id: string, axis: string, x: number, y: number, z: number, parent?: string) {
    nodes.push({ id, axis, at: [x, y, z - (parent ? 0 : 1)], keys: 30, parent });
  }
  function box(id: string, size: number[], x: number, y: number, z: number, parent?: string) {
    nodes.push({ id, size, at: [x, y, z - (parent ? 0 : 1)], parent, color: '#df9930' });
  }
  function axle(id: string, zM: number, ratio: number, parent?: string, offset = 0) {
    const wheels: [string, string] = [id + 'L', id + 'R'],
      steers: [string, string] | undefined = ratio ? [id + 'SL', id + 'SR'] : undefined;
    v.axles.push({ zM, ratio, trackM: 2, radiusM: 0.5, widthM: 0.36, wheels, steers, driven: true });
    wheels.forEach((wheel, i) => {
      const x = 1 - 2 * i;
      if (steers) joint(steers[i], 'y', x, 0.5, zM - offset, parent);
      joint(wheel, 'x', steers ? 0 : x, steers ? 0 : 0.5, steers ? 0 : zM - offset, steers?.[i] ?? parent);
      nodes.push({
        id: wheel + 'Tyre',
        parent: wheel,
        shape: 'cylinder',
        size: [1, 0.36, 1],
        rot: [0, 0, 90],
        color: '#293645',
      });
      v.layers![wheel + 'Tyre'] = 'support';
    });
  }
  axle('rear', 0, 0);
  axle('front', 4.5, 1);
  box('frame', [1.6, 0.55, 7], 0, 0.8, 2);
  box('cab', [2.3, 2, 1.9], 0, 2.1, 4.5);
  box('floor', [width, 0.2, 4.4], 0, 1.3, 1);
  for (const i of [-1, 1])
    box(i === 1 ? 'leftRail' : 'rightRail', [0.1, 1, 4.4], (i * (width - 0.1)) / 2, 1.9, 1);
  box('bed', [width - 0.2, 0.95, 4.2], 0, 1.9, 1);
  v.layers!.bed = 'receive';
  return { name: 'Synthetic ' + model, vehicle: v, nodes };
}
