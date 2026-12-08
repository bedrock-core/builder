import { world } from '@minecraft/server';
import template from 'virtual:template';

const profile = "__PROFILE_LABEL__";

world.sendMessage(profile + ': ' + template.message);
