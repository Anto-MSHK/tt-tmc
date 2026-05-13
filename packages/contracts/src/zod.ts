import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z as zBase } from 'zod';

extendZodWithOpenApi(zBase);

export const z = zBase;
