import settings from '../data/settings.json' with { type: 'json' };
import { label } from './shared.ts';
export const message = label + ': ' + settings.message;

