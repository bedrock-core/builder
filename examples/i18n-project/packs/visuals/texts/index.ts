import manifest from '../manifest.json';
import { createI18n } from '@bedrock-core/i18n';
import cs_CZ from './cs_CZ';
import en_US from './en_US';

export const i18n = createI18n({ en_US, cs_CZ }, { namespace: manifest.namespace });
