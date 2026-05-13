import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

import { generateOpenApiDocument } from '../openapi-registry.js';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = join(here, '..', '..', 'openapi.yaml');
const doc = generateOpenApiDocument();

writeFileSync(outPath, YAML.stringify(doc), 'utf8');
console.log('Wrote', outPath);
