const PLURAL = { light: 'Lichter', switch: 'Schalter', climate: 'Heizungen', cover: 'Rollläden', lock: 'Schlösser' };

export function phrase(type, patch, pending = false) {
  if (type === 'lock') {
    const done = patch.locked ? 'abgeschlossen' : 'aufgeschlossen';
    return pending ? `wird ${done}` : done;
  }
  if (type === 'cover') {
    if (pending) {
      if (patch.position === 100) return 'fährt hoch';
      if (patch.position === 0) return 'fährt herunter';
      return `fährt auf ${patch.position} %`;
    }
    if (patch.position === 100) return 'hochgefahren';
    if (patch.position === 0) return 'heruntergefahren';
    return `auf ${patch.position} % gefahren`;
  }
  if (type === 'climate') {
    if (patch.target !== undefined) return `auf ${String(patch.target).replace('.', ',')} °C gestellt`;
    return patch.mode === 'off' ? 'ausgeschaltet' : 'eingeschaltet';
  }
  if (patch.on === false) return 'ausgeschaltet';
  if (patch.brightness !== undefined) return `auf ${patch.brightness} % gestellt`;
  if (patch.temp !== undefined) return `auf ${patch.temp} K gestellt`;
  return 'eingeschaltet';
}

export function describeActions(actions, devices) {
  const groups = new Map();
  for (const { id, patch } of actions) {
    const device = devices.find((entry) => entry.id === id);
    if (!device) continue;
    const text = phrase(device.type, patch, Boolean(device.pending));
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(device);
  }
  const sentences = [...groups].map(([text, list]) => {
    let subject = list.map((device) => device.name).join(', ');
    if (list.length > 3) {
      const types = new Set(list.map((device) => device.type));
      subject = `${list.length} ${types.size === 1 ? PLURAL[list[0].type] : 'Geräte'}`;
    }
    return `${subject} ${text}`;
  });
  return sentences.length ? `${sentences.join('; ')}.` : '';
}
