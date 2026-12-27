// Stands in for Amazon: a fetch that answers the addresses src/adapters/alexa.js uses. It was written from the same notes
// as the adapter, so it shows that Rulla does what it should with these answers, not that Amazon gives them.
export function fakeAmazon() {
  const amazon = { calls: [], said: [], session: 1, valid: true, status: 200, deregistered: false, code: 'ANcode1', csrfAt: '/spa/index.html' };
  const answer = (status, data, headers) => new Response(data === undefined ? '' : JSON.stringify(data), { status, headers });
  amazon.fetch = async (address, options = {}) => {
    const url = new URL(address);
    const headers = new Headers(options.headers);
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : Object.fromEntries(options.body ?? []);
    amazon.calls.push(`${options.method} ${url.origin}${url.pathname}`);
    if (url.pathname === '/auth/register') {
      const { authorization_code: code, code_verifier: verifier, client_id: client } = body.auth_data;
      if (code !== amazon.code || !verifier || !Buffer.from(client, 'hex').toString().startsWith(body.registration_data.device_serial)) return answer(400, { response: { error: { code: 'InvalidValue' } } });
      amazon.code = null;
      return answer(200, { response: { success: { tokens: { bearer: { access_token: 'Atna|a', refresh_token: 'Atnr|secret', expires_in: '3600' } } } } });
    }
    if (url.pathname === '/ap/exchangetoken/cookies') {
      if (!amazon.valid || body.source_token !== 'Atnr|secret') return answer(400, { response: { error: { code: 'InvalidToken' } } });
      return answer(200, { response: { tokens: { cookies: { '.amazon.de': [{ Name: 'session-id', Value: String(amazon.session) }, { Name: 'at-acbde', Value: 'x' }] } } } });
    }
    if (url.pathname === '/auth/token') return answer(200, { access_token: 'Atna|b' });
    if (url.pathname === '/auth/deregister') {
      amazon.deregistered = headers.get('authorization') === 'Bearer Atna|b';
      return answer(200, {});
    }
    const cookie = headers.get('cookie') ?? '';
    if (!cookie.includes(`session-id=${amazon.session};`)) return answer(302, undefined, { location: 'https://www.amazon.de/ap/signin' });
    if (url.pathname === amazon.csrfAt) return answer(200, {}, { 'set-cookie': 'csrf=-77; Domain=.amazon.de; Path=/' });
    if (url.pathname === '/api/devices-v2/device') {
      const echo = (serialNumber, accountName, online = true) => ({ serialNumber, accountName, online, deviceType: 'A3S5', deviceOwnerCustomerId: 'OWNER', capabilities: ['MICROPHONE'] });
      return answer(200, { devices: [{ ...echo('TV', 'Fernseher'), capabilities: [] }, echo('E1', 'Echo Küche'), echo('E2', 'Echo Flur'), echo('E3', 'Echo Keller', false)] });
    }
    if (url.pathname === '/api/users/me') return answer(200, { id: 'CUSTOMER' });
    if (url.pathname === '/api/behaviors/preview') {
      if (headers.get('csrf') !== '-77' || !cookie.includes('csrf=-77')) return answer(403);
      if (amazon.status !== 200) return answer(amazon.status);
      const node = JSON.parse(body.sequenceJson).startNode.nodesToExecute[0];
      amazon.said.push([node.type, node.operationPayload.deviceSerialNumber, node.operationPayload.customerId, node.operationPayload.text]);
      return answer(200, {});
    }
    return answer(404);
  };
  return amazon;
}

export const landing = (code) => `https://www.amazon.de/ap/maplanding?openid.mode=id_res&openid.oa2.authorization_code=${code}&openid.ns=x`;
