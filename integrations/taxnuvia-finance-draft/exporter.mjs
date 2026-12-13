import { contract } from './contract.mjs';
export const source = "mealdeck";
export const enabled = false;
export function buildDraft(input, now) { return contract.buildSyntheticDraft(source, input, now); }
