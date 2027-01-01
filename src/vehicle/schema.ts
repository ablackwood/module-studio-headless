import { z } from 'zod';
const id = z.string().regex(/^[A-Za-z][\w-]{0,39}$/);
const n = z.number().min(-1000).max(1000),
  positive = n.positive(),
  angle = positive.lt(89);
const xyz = z.tuple([n, n, n]);
export const declaration = z.strictObject({
  model: z.enum(['front', 'rear', 'hinge', 'tracks', 'multi', 'tow', 'stationary']),
  referenceM: xyz,
  toleranceM: positive.max(0.1),
  rationale: z.string().min(1),
  limits: z
    .strictObject({
      forwardMps: positive,
      reverseMps: n.nonnegative(),
      accelMps2: positive,
      brakeMps2: positive,
      lateralMps2: positive,
      steerDeg: angle,
      rateDegS: positive,
      wheelDeg: angle,
      wheelRateDegS: positive,
      restSteer: z.boolean(),
    })
    .partial(),
  axles: z
    .array(
      z.strictObject({
        zM: n,
        trackM: positive,
        radiusM: positive,
        widthM: positive,
        ratio: n,
        driven: z.boolean(),
        wheels: z.tuple([id, id]),
        steers: z.tuple([id, id]).optional(),
      }),
    )
    .max(10),
  hinge: z.strictObject({ joint: id, zM: positive }).optional(),
  tracks: z
    .strictObject({
      gaugeM: positive,
      radiusM: positive,
      lengthM: positive,
      left: id,
      right: id,
      pivotDegS: n.nonnegative(),
      minRadiusM: positive,
    })
    .optional(),
  tow: z.strictObject({ joint: id, zM: n, lengthM: positive, limitDeg: angle }).optional(),
  tool: z
    .strictObject({
      joint: id,
      sign: z.union([z.literal(1), z.literal(-1)]).optional(),
      limitDeg: positive.max(360),
      rateDegS: positive,
      movingMps: n.nonnegative(),
      movingSteerDeg: n.nonnegative(),
      movingLimitDeg: n.nonnegative(),
    })
    .optional(),
  layers: z.record(id, z.enum(['solid', 'support', 'soil', 'receive', 'clearance', 'decorative'])).optional(),
  dimensionsM: z.strictObject({ length: positive, width: positive, height: positive }).partial().optional(),
  hardpoints: z.record(id, xyz).optional(),
  ratings: z
    .record(
      id,
      z.strictObject({
        value: n,
        unit: z.string(),
        source: z.enum(['estimated', 'authored']),
        reason: z.string().min(1),
      }),
    )
    .optional(),
});
export type Declaration = z.infer<typeof declaration>;
