import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { adapterError, AppError, invalid } from '../errors.js';
import { Adapter } from './base.js';

// Amazon has no public interface for this. These are the addresses its own Alexa app uses, as found out by the projects
// alexa-cookie and aioamazondevices, so any of it may change without notice. The user signs in on Amazon's page in the
// browser: Rulla never sees the password, only the one-time code in the address of the last page.
const SITE = 'https://www.amazon.de';
const ALEXA = 'https://alexa.amazon.de';
const REGISTRY = ['https://api.amazon.com', 'https://api.amazon.de'];
const HANDLE = 'amzn_dp_project_dee_ios_de';
const DEVICE_TYPE = 'A2IVLV5VM2W81';
const APP = { app_name: 'Rulla', app_version: '1.0' };
const CSRF_PATHS = ['/api/language', '/spa/index.html', '/api/devices-v2/device?cached=false', '/api/strings'];
const REFRESH_MS = 15 * 60_000;
const TIMEOUT_MS = 10_000;

const clientId = (serial) => Buffer.from(`${serial}#${DEVICE_TYPE}`).toString('hex');
const expired = () => new AppError(502, 'alexa_login', 'Die Anmeldung bei Amazon gilt nicht mehr. Trenne Alexa und melde dich neu an.');

async function call(fetchImpl, url, { method = 'GET', headers = {}, json, form } = {}) {
  try {
    const response = await fetchImpl(url, {
      method,
      headers: { 'user-agent': 'Rulla/1.0', 'accept-language': 'de-DE', ...(json && { 'content-type': 'application/json; charset=utf-8' }), ...headers },
      body: json ? JSON.stringify(json) : form ? new URLSearchParams(form) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {}
    return { status: response.status, data, cookies: response.headers.getSetCookie() };
  } catch {
    // The cause may name the address or headers, which hold secrets.
    throw adapterError('Amazon ist nicht erreichbar.', 'unreachable');
  }
}

export function beginLogin() {
  const login = { serial: randomUUID().replaceAll('-', '').toUpperCase(), verifier: randomBytes(32).toString('base64url') };
  const query = new URLSearchParams({
    'openid.return_to': `${SITE}/ap/maplanding`,
    'openid.assoc_handle': HANDLE,
    pageId: HANDLE,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
    accountStatusPolicy: 'P1',
    'openid.mode': 'checkid_setup',
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.ns.oa2': 'http://www.amazon.com/ap/ext/oauth/2',
    'openid.ns.pape': 'http://specs.openid.net/extensions/pape/1.0',
    'openid.pape.max_auth_age': '0',
    'openid.oa2.client_id': `device:${clientId(login.serial)}`,
    'openid.oa2.response_type': 'code',
    'openid.oa2.scope': 'device_auth_access',
    'openid.oa2.code_challenge_method': 'S256',
    'openid.oa2.code_challenge': createHash('sha256').update(login.verifier).digest('base64url'),
  });
  return { login, url: `${SITE}/ap/signin?${query}` };
}

export function codeFrom(address) {
  let url;
  try {
    url = new URL(String(address).trim());
  } catch {
    throw invalid('Das ist keine vollständige Adresse. Kopiere die ganze Adresszeile, sie beginnt mit https://www.amazon.de/ap/maplanding');
  }
  const code = url.searchParams.get('openid.oa2.authorization_code');
  if (!/^www\.amazon\.(de|com)$/.test(url.hostname) || !code || code.length > 2000) {
    throw invalid('In dieser Adresse steht keine fertige Anmeldung. Kopiere sie erst, wenn du dich bei Amazon ganz angemeldet hast.');
  }
  return code;
}

export async function finishLogin({ serial, verifier }, code, fetchImpl) {
  const json = {
    requested_extensions: ['device_info', 'customer_info'],
    requested_token_type: ['bearer', 'mac_dms', 'website_cookies'],
    cookies: { website_cookies: [], domain: '.amazon.de' },
    registration_data: {
      domain: 'Device', device_type: DEVICE_TYPE, device_serial: serial, device_model: 'Rulla', os_version: '1', software_version: '1',
      device_name: "%FIRST_NAME%'s%DUPE_STRATEGY_1ST%Rulla", ...APP,
    },
    auth_data: {
      client_id: clientId(serial), authorization_code: code, code_verifier: verifier,
      code_algorithm: 'SHA-256', client_domain: 'DeviceLegacy', use_global_authentication: 'true',
    },
  };
  for (const host of REGISTRY) {
    const { data } = await call(fetchImpl, `${host}/auth/register`, { method: 'POST', json });
    const refresh = data?.response?.success?.tokens?.bearer?.refresh_token;
    if (typeof refresh === 'string' && refresh) return refresh;
  }
  throw adapterError('Amazon hat die Anmeldung nicht angenommen. Der Code gilt nur kurz und nur einmal, melde dich bitte noch einmal an.');
}

export class AlexaAdapter extends Adapter {
  echoes = [];
  #session = null;
  #dead = false;

  async #open() {
    if (this.#dead) throw expired();
    const { status, data } = await call(this.fetch, `${SITE}/ap/exchangetoken/cookies`, {
      method: 'POST',
      form: {
        ...APP, domain: '.amazon.de', source_token: this.source.token, source_token_type: 'refresh_token', requested_token_type: 'auth_cookies',
        'di.os.name': 'iOS', 'di.os.version': '16.6', 'di.hw.version': 'iPhone', 'di.sdk.version': '6.12.4',
      },
    });
    if (data?.response?.error?.code === 'InvalidToken') {
      this.#dead = true; // asking again every minute would change nothing
      throw expired();
    }
    const list = data?.response?.tokens?.cookies?.['.amazon.de'];
    if (status !== 200 || !Array.isArray(list)) throw adapterError('Amazon hat keine Sitzung geöffnet. Neuer Versuch folgt.');
    const cookie = list.map(({ Name, Value }) => `${Name}=${Value}`).join('; ');
    for (const path of CSRF_PATHS) {
      const { cookies } = await call(this.fetch, `${ALEXA}${path}`, { headers: { cookie } });
      const csrf = cookies.map((line) => /^csrf=([^;]+)/.exec(line)?.[1]).find(Boolean);
      if (csrf) return { cookie: `${cookie}; csrf=${csrf}`, csrf };
    }
    throw adapterError('Alexa hat keine Sitzung geöffnet. Neuer Versuch folgt.');
  }

  // Only a refusal is repeated, so a command never runs twice.
  async #ask(path, options) {
    for (let attempt = 0; ; attempt++) {
      const session = await (this.#session ??= this.#open());
      const answer = await call(this.fetch, `${ALEXA}${path}`, { ...options, headers: { cookie: session.cookie, csrf: session.csrf } });
      const refused = answer.status === 401 || answer.status === 403 || (answer.status >= 300 && answer.status < 400);
      if (!refused) return answer;
      this.#session = null;
      if (attempt) throw adapterError('Alexa lehnt den Zugriff ab.');
    }
  }

  async #request(path, options) {
    try {
      return await this.#ask(path, options);
    } catch (error) {
      this.#session = null;
      throw error;
    }
  }

  async #read() {
    const { data } = await this.#request('/api/devices-v2/device?cached=false');
    if (!Array.isArray(data?.devices)) throw adapterError('Alexa hat keine Geräteliste geschickt.');
    this.customer ??= (await this.#request('/api/users/me')).data?.id;
    const echoes = data.devices
      .filter((device) => device.serialNumber && device.deviceType && device.capabilities?.includes('MICROPHONE'))
      .map((device) => ({
        id: device.serialNumber, type: device.deviceType, name: device.accountName ?? 'Echo', online: device.online !== false, owner: device.deviceOwnerCustomerId,
      }));
    if (isDeepStrictEqual(echoes, this.echoes)) return;
    this.echoes = echoes;
    this.emit('structure');
  }

  async connect() {
    this.closed = false;
    await this.#read();
    this.setStatus('ok');
    const tick = async () => {
      try {
        await this.#read();
        if (!this.closed) this.setStatus('ok');
      } catch (error) {
        if (!this.closed) this.setStatus('error', error.message);
      }
      if (!this.closed) wait();
    };
    const wait = () => {
      this.timer = setTimeout(tick, this.pollMs ?? REFRESH_MS);
      this.timer.unref?.();
    };
    wait();
  }

  async say(text, id) {
    const echo = id ? this.echoes.find((entry) => entry.id === id) : this.echoes.find((entry) => entry.online) ?? this.echoes[0];
    if (!echo) throw adapterError(id ? 'Der gewählte Echo gehört nicht mehr zu deinem Konto.' : 'In deinem Konto ist kein Echo.');
    if (!echo.online) throw adapterError(`${echo.name} ist nicht mit dem Internet verbunden.`);
    const model = 'com.amazon.alexa.behaviors.model';
    const sequence = {
      '@type': `${model}.Sequence`,
      startNode: {
        '@type': `${model}.SerialNode`,
        nodesToExecute: [{
          '@type': `${model}.OpaquePayloadOperationNode`,
          type: 'Alexa.TextCommand',
          operationPayload: {
            deviceType: echo.type, deviceSerialNumber: echo.id, locale: 'de-DE', customerId: this.customer ?? echo.owner,
            skillId: 'amzn1.ask.1p.tellalexa', text,
          },
        }],
      },
    };
    const { status } = await this.#request('/api/behaviors/preview', {
      method: 'POST', json: { behaviorId: 'PREVIEW', sequenceJson: JSON.stringify(sequence), status: 'ENABLED' },
    });
    if (status === 429) throw adapterError('Zu viele Befehle an Alexa. Warte einen Moment.');
    if (status !== 200) throw adapterError('Alexa hat den Befehl nicht angenommen.');
    this.setStatus('ok');
  }

  // Signs Rulla out at Amazon; the stored token is worthless afterwards.
  async forget() {
    const { data } = await call(this.fetch, `${REGISTRY[0]}/auth/token`, {
      method: 'POST', form: { ...APP, source_token: this.source.token, source_token_type: 'refresh_token', requested_token_type: 'access_token' },
    });
    if (typeof data?.access_token !== 'string') return false;
    const { status } = await call(this.fetch, `${REGISTRY[0]}/auth/deregister`, {
      method: 'POST', headers: { authorization: `Bearer ${data.access_token}` }, json: { deregister_all_existing_accounts: false },
    });
    return status === 200;
  }
}
