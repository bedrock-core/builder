import manifest from '../manifest.json' with { type: 'json' };
import { count } from './helper.ts';

export default Promise.resolve({ count, version: manifest.header.version });
