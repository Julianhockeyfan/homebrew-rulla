import { AlexaAdapter } from './alexa.js';
import { HomeAssistantAdapter } from './homeassistant.js';
import { HomebridgeAdapter } from './homebridge.js';
import { HueAdapter } from './hue.js';
import { ShellyAdapter } from './shelly.js';

export const LABELS = { homeassistant: 'Home Assistant', homebridge: 'Homebridge', hue: 'Philips Hue', shelly: 'Shelly', alexa: 'Alexa' };

const TYPES = { homeassistant: HomeAssistantAdapter, homebridge: HomebridgeAdapter, hue: HueAdapter, shelly: ShellyAdapter, alexa: AlexaAdapter };

export const createAdapter = (source, deps) => new TYPES[source.type](source, deps);
