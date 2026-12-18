import { z } from 'zod';
import { MAX_SNAP_TOLERANCE } from '../model/featureSnap';
import { moveAnchorInput } from './precisionMoveSchema';

const ids = z.array(z.string().min(1).max(200)).min(1).max(128);
const picked = z.object({
  kind: z.literal('picked'), feature: z.enum(['face', 'edge', 'vertex']), source: moveAnchorInput, target: moveAnchorInput,
}).strict();
const auto = z.object({
  kind: z.literal('auto'), movingObjectIds: ids, stationaryObjectIds: ids, tolerance: z.number().gt(0).lte(MAX_SNAP_TOLERANCE),
}).strict();
export const featureSnapInput = z.discriminatedUnion('kind', [picked, auto]);
/** Command parameter schemas must be one JSON object; featureSnapInput still enforces the per-kind fields on apply. */
export const featureSnapParameters = z.object({ ...picked.partial().shape, ...auto.partial().shape, kind: z.enum(['picked', 'auto']) }).strict();
