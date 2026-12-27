import { Adapter } from './base.js';

const light = (on, brightness, temp) => ({
  type: 'light',
  caps: temp ? ['brightness', 'temp'] : ['brightness'],
  state: temp ? { on, brightness, temp } : { on, brightness },
});
const plug = (on, power) => ({ type: 'switch', caps: ['power'], state: { on, power: on ? power : 0 }, load: power });
const climate = (target, current) => ({ type: 'climate', state: { target, current, mode: 'heat' } });
const cover = (position) => ({ type: 'cover', state: { position } });

const HOME = [
  ['wz-decke', 'Deckenlicht', 'Wohnzimmer', light(false, 70, 2700)],
  ['wz-steh', 'Stehlampe', 'Wohnzimmer', light(true, 40, 2400)],
  ['wz-heizung', 'Heizung Wohnzimmer', 'Wohnzimmer', climate(21, 20.4)],
  ['wz-rollladen', 'Rollladen Wohnzimmer', 'Wohnzimmer', cover(100)],
  ['ku-licht', 'Küchenlicht', 'Küche', light(true, 85, 4000)],
  ['ku-kaffee', 'Kaffeemaschine', 'Küche', plug(false, 1250)],
  ['sz-nacht', 'Nachttischlampe', 'Schlafzimmer', light(false, 30, 2300)],
  ['sz-heizung', 'Heizung Schlafzimmer', 'Schlafzimmer', climate(18, 18.3)],
  ['sz-rollladen', 'Rollladen Schlafzimmer', 'Schlafzimmer', cover(30)],
  ['bad-licht', 'Spiegellicht', 'Bad', light(false, 100)],
  ['bad-heizung', 'Heizung Bad', 'Bad', climate(22, 21.2)],
  ['bad-feuchte', 'Luftfeuchtigkeit Bad', 'Bad', { type: 'sensor', state: { kind: 'humidity', value: 54, unit: '%' } }],
  ['flur-licht', 'Flurlicht', 'Flur', light(false, 60)],
  ['flur-tuer', 'Haustür', 'Flur', { type: 'lock', state: { locked: true } }],
  ['flur-bewegung', 'Bewegung Flur', 'Flur', { type: 'sensor', state: { kind: 'motion', value: false, unit: '' } }],
  ['az-lampe', 'Schreibtischlampe', 'Arbeitszimmer', light(false, 80, 5000)],
  ['az-temp', 'Temperatur Arbeitszimmer', 'Arbeitszimmer', { type: 'sensor', state: { kind: 'temperature', value: 20.8, unit: '°C' } }],
];

const round = (value) => Math.round(value * 10) / 10;

export class DemoAdapter extends Adapter {
  constructor(source = { id: 'demo', type: 'demo' }, deps = {}) {
    super(source, deps);
    this.random = deps.random ?? Math.random;
    this.loads = new Map();
  }

  async connect() {
    this.replace(
      HOME.map(([local, name, room, { load, ...fields }]) => {
        const device = this.device(local, { name, room, ...fields, state: { ...fields.state } });
        if (load) this.loads.set(device.id, load);
        return device;
      }),
    );
    this.setStatus('ok');
    clearInterval(this.timer);
    this.timer = setInterval(() => this.drift(), 15000);
    this.timer.unref();
  }

  drift() {
    const step = () => (this.random() - 0.5) * 0.3;
    for (const device of this.devices()) {
      const state = { ...device.state };
      if (device.type === 'climate') {
        const goal = state.mode === 'heat' ? state.target : 17;
        const diff = goal - state.current;
        state.current = round(state.current + Math.sign(diff) * Math.min(Math.abs(diff), 0.2));
      } else if (state.kind === 'temperature') {
        state.value = round(Math.min(23, Math.max(19, state.value + step())));
      } else if (state.kind === 'humidity') {
        state.value = Math.round(Math.min(65, Math.max(45, state.value + step() * 8)));
      } else continue;
      this.put({ ...device, state });
    }
  }

  async set(id, patch) {
    const device = this.require(id);
    const load = this.loads.get(device.id);
    const extra = load && 'on' in patch ? { power: patch.on ? load : 0 } : {};
    this.apply(id, { ...patch, ...extra });
  }

  async close() {
    await super.close();
    clearInterval(this.timer);
  }
}

export function demoScenes() {
  const set = (local, patch) => ({ id: `demo:${local}`, patch });
  return [
    {
      id: 'demo-morgen', name: 'Guten Morgen', icon: 'sun',
      actions: [
        set('sz-rollladen', { position: 100 }), set('wz-rollladen', { position: 100 }),
        set('ku-licht', { on: true, brightness: 80, temp: 4500 }), set('ku-kaffee', { on: true }),
        set('bad-heizung', { target: 22 }),
      ],
    },
    {
      id: 'demo-film', name: 'Filmabend', icon: 'film',
      actions: [
        set('wz-decke', { on: false }), set('wz-steh', { on: true, brightness: 20, temp: 2200 }),
        set('ku-licht', { on: false }), set('wz-rollladen', { position: 0 }),
      ],
    },
    {
      id: 'demo-nacht', name: 'Gute Nacht', icon: 'moon',
      actions: [
        set('wz-decke', { on: false }), set('wz-steh', { on: false }), set('ku-licht', { on: false }),
        set('flur-licht', { on: false }), set('az-lampe', { on: false }), set('ku-kaffee', { on: false }),
        set('sz-rollladen', { position: 0 }), set('wz-rollladen', { position: 0 }),
        set('sz-heizung', { target: 17 }), set('flur-tuer', { locked: true }),
      ],
    },
    {
      id: 'demo-aus', name: 'Alles aus', icon: 'door',
      actions: ['wz-decke', 'wz-steh', 'ku-licht', 'sz-nacht', 'bad-licht', 'flur-licht', 'az-lampe', 'ku-kaffee'].map(
        (local) => set(local, { on: false }),
      ),
    },
  ].map((scene) => ({ ...scene, demo: true }));
}

export function demoAutomations() {
  return [
    {
      id: 'demo-wecken', name: 'Werktags Küchenlicht', enabled: true,
      trigger: { type: 'time', at: '06:45', days: [1, 2, 3, 4, 5] },
      actions: [{ type: 'device', id: 'demo:ku-licht', patch: { on: true, brightness: 60 } }],
      lastRun: null, demo: true,
    },
    {
      id: 'demo-abend', name: 'Licht bei Sonnenuntergang', enabled: true,
      trigger: { type: 'sun', event: 'sunset', offset: 0 },
      actions: [{ type: 'device', id: 'demo:wz-steh', patch: { on: true, brightness: 40 } }],
      lastRun: null, demo: true,
    },
  ];
}
