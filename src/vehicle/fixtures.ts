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
  function tool(axis: string, y: number, z: number, parent?: string) {
    joint('tool', axis, 0, y, z, parent);
    v.tool = {
      joint: 'tool',
      limitDeg: axis === 'y' ? 180 : 60,
      rateDegS: 45,
      movingMps: 2,
      movingSteerDeg: 15,
      movingLimitDeg: 50,
    };
  }
  if (model === 'tracks') {
    v.tracks = {
      left: 'left',
      right: 'right',
      gaugeM: 2.55,
      lengthM: 4,
      radiusM: 0.5,
      pivotDegS: 30,
      minRadiusM: 2,
    };
    box('base', [2, 1, 4], 0, 1, 0);
    for (const [i, id] of ['left', 'right'].entries()) {
      joint(id, 'x', (0.5 - i) * 2.55, 0.5, 0);
      box(id + 'Sprocket', [0.4, 0.8, 0.8], 0, 0, 0, id);
      box(id + 'Track', [0.55, 0.95, 4], (0.5 - i) * 2.55, 0.5, 0);
    }
    box('blade', [4.94, 1.2, 0.3], 0, 0.6, 4.25);
    v.layers!.blade = 'soil';
  } else if (model === 'stationary') {
    box('base', [3, 1, 4], 0, 0.5, 0);
    tool('y', 1.5, 0);
    box('boom', [0.4, 0.5, 6], 0, 0, 3, 'tool');
  } else if (model === 'hinge') {
    axle('rear', 0, 0);
    joint('link', 'y', 0, 0, 1.6);
    v.hinge = { joint: 'link', zM: 1.6 };
    axle('front', 3.2, 0, 'link', 1.6);
    box('base', [1.6, 1.6, 2.5], 0, 1.3, 0);
    box('nose', [1.6, 0.85, 2], 0, 1, 1.3, 'link');
    for (const side of [-1, 1])
      box(side === 1 ? 'liftL' : 'liftR', [0.16, 2, 0.32], side * 0.37, 2.3, 1.6, 'link');
    box('crosshead', [0.96, 0.2, 0.32], 0, 3.3, 1.6, 'link');
    tool('x', 3.3, 1.6, 'link');
    box('arm', [0.35, 0.25, 2.4], 0, 0, 1.2, 'tool');
    box('bucket', [2.3, 0.55, 1.1], 0, -0.1, 2.5, 'tool');
  } else if (model === 'front') {
    axle('rear', 0, 0);
    axle('front', 4.5, 1);
    box('frame', [1.6, 0.55, 7], 0, 0.8, 2);
    box('cab', [2.3, 2, 1.9], 0, 2.1, 4.5);
    tool('x', 1.3, -1.2);
    v.tool!.sign = -1;
    box('floor', [width, 0.2, 4.4], 0, 0, 2.2, 'tool');
    for (const i of [-1, 1])
      box(i === 1 ? 'leftRail' : 'rightRail', [0.1, 1, 4.4], (i * (width - 0.1)) / 2, 0.6, 2.2, 'tool');
    box('bed', [width - 0.2, 0.95, 4.2], 0, 0.6, 2.2, 'tool');
    v.layers!.bed = 'receive';
  } else {
    const length = 3.114,
      dir = model === 'rear' ? -1 : 1;
    axle('fixed', 0, 0);
    axle('moving', dir * length, 1);
    box('body', [2, 1.4, 4.6], 0, 1.2, dir * 1.5);
    if (model === 'multi') {
      axle('middle', length / 2, 0.5);
      box('drum', [2.305, 1, 1], 0, 0.5, 3.7);
    }
    if (model === 'tow') {
      joint('hitch', 'y', 0, 0, -1.4);
      v.tow = { joint: 'hitch', zM: -1.4, lengthM: 4, limitDeg: 60 };
      box('drawbar', [0.2, 0.25, 1.6], 0, 0.5, -0.8, 'hitch');
      box('trailer', [width, 1.6, 4.6], 0, 1, -4, 'hitch');
    }
  }
  return { name: 'Synthetic ' + model, vehicle: v, nodes };
}
