import { basename } from 'node:path';
import { prefix } from '../../../shared/prefix.ts';

export default { message: prefix + basename('/generated/pack-data') };
