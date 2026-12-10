/**
 * The sea cave under the west cliffs, where the captain hid the seal coat, and the choice the coat brings.
 *
 * Pure data and rules (no three, no DOM, no storage), so scripts/check-mystery.ts can check them.
 */
import type { V2 } from './story';

/**
 * The cave: its mouth at the foot of the cliff, the way out to sea from it (a heading: x by sine, z by cosine), how
 * near a raft must be to go in, how far the seal keeps off, and what it gives.
 */
export const CAVE: { at: V2; out: number; reach: number; keepOff: number; gives: string[] } = {
  at: [-868, -68],
  out: (260 * Math.PI) / 180,
  reach: 9,
  keepOff: 14,
  gives: ['sealCoat'],
};
