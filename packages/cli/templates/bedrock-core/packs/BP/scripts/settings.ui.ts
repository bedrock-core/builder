import { registerConfig } from '@bedrock-core/config';
import manifest from '../manifest.json';

const configDef = {
  server: {
    general: {
      $label: 'General',
      $description: 'Basic behavior for everyone on the world.',
      greetingEnabled: { type: 'boolean', default: true, label: 'Greeting Enabled' },
      greetingColor: { type: 'select', default: 'yellow', options: ['yellow', 'green', 'aqua'], label: 'Greeting Color' },
    },
  },
  player: {
    showTips: { type: 'boolean', default: true, label: 'Show Tips' },
    notify: {
      type: 'multiselect',
      options: ['join', 'death', 'advancement'],
      default: ['join'],
      label: 'Notifications',
    },
  },
} as const;

export default { manifest, config: registerConfig(configDef) };
