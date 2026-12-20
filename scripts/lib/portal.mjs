import fs from 'node:fs';
import path from 'node:path';
import { root } from './project.mjs';

// Prefer a local checkout for portable builds and isolated test fixtures.
const local = path.join(root, 'myportal');
const external = path.resolve(root, '../classnode-portal/v2');
export const portalRoot = fs.existsSync(local) ? local : external;
