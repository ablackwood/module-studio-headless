import * as cad from 'replicad';
import type { Vec3 } from '../model/types';

export function faceCentroid(face: cad.Face): Vec3 {
  const properties = cad.measureShapeSurfaceProperties(face);
  try { return properties.centerOfMass; } finally { properties.delete(); }
}

// Loft the actual trimmed wires, not sampled polygons. All holes share the same scale center.
export function scaledFaceExtrusion(face: cad.Face, displacement: Vec3, endScale: number): cad.Shape3D {
  const center = faceCentroid(face), wires = [face.clone().outerWire(), ...face.clone().innerWires()];
  const start = new cad.CompoundSketch(wires.map(wire => new cad.Sketch(wire)));
  const endSketches: cad.Sketch[] = [];
  let end: cad.CompoundSketch | undefined;
  try {
    for (const wire of wires) {
      const copy = wire.clone();
      let scaled: cad.Wire | undefined;
      try {
        scaled = copy.scale(endScale, center);
        endSketches.push(new cad.Sketch(scaled.translate(displacement)));
      } finally { copy.delete(); scaled?.delete(); }
    }
    end = new cad.CompoundSketch(endSketches);
    return start.loftWith(end, { ruled: true });
  } finally {
    start.delete();
    if (end) end.delete(); else endSketches.forEach(sketch => sketch.delete());
  }
}
