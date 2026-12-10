import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const manifest = JSON.parse(fs.readFileSync(path.join(root, 'agent-network.json'), 'utf8'));
export const noSleep = async () => {};
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
