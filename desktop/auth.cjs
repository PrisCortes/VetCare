// Sesión conectada efímera: el renderizador nunca recibe cookie ni CSRF.
function createAuthClient(origin) {
  let cookie = '', csrf = '';
  const actions = {
    login: ['POST','/auth/login'], session: ['GET','/auth/session'], logout: ['POST','/auth/logout'],
    users: ['GET','/admin/users'], createUser: ['POST','/admin/users'], updateUser: ['PATCH','/admin/users'],
    owners: ['GET','/owners'], createOwner: ['POST','/owners'], updateOwner: ['PATCH','/owners'],
    patients: ['GET','/patients'], createPatient: ['POST','/patients'], updatePatient: ['PATCH','/patients'],
    validateAttention: ['POST','/attention/validate'],consultations:['GET','/consultations'],createConsultation:['POST','/consultations'],updateConsultation:['PATCH','/consultations'],consultationDocument:['POST','/consultations/document'],sanitaryEvents:['GET','/sanitary-events'],createSanitaryEvent:['POST','/sanitary-events'],updateSanitaryEvent:['PATCH','/sanitary-events'],
    history:['GET','/history'],carnet:['GET','/carnet'],consultationVersions:['GET','/consultation-versions'],offlineBootstrap:['POST','/offline/bootstrap'],syncPush:['POST','/sync/push'],syncConflicts:['GET','/sync/conflicts'],reviewSyncConflict:['PATCH','/sync/conflicts']
  };
  const client=async (action, data, options={}) => {
    if (!Object.hasOwn(actions, action)) throw new Error('Acción no permitida.');
    const [method, path] = actions[action];
    const body = method === 'GET' ? undefined : JSON.stringify(data ?? {});
    if (body && Buffer.byteLength(body) > (['validateAttention','createConsultation','updateConsultation','createSanitaryEvent','updateSanitaryEvent','syncPush'].includes(action)?524288:16384)) throw new Error('Solicitud demasiado grande.');
    const timeoutMs=Number.isInteger(options.timeoutMs)&&options.timeoutMs>=500&&options.timeoutMs<=25000?options.timeoutMs:25000;
    try {
      const suffix = method === 'GET' && data ? '?' + new URLSearchParams(data) : '';
      const response = await fetch(origin + '/api/v1' + path + suffix, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body,
      });
      const result = await response.json();
      if (response.ok) {
        for (const value of response.headers.getSetCookie()) if (value.startsWith('vc_session=')) cookie = value.split(';')[0];
        if (typeof result.csrf === 'string') csrf = result.csrf;
        if (action === 'logout') { cookie = ''; csrf = ''; }
      }
      if (response.status === 401) { cookie = ''; csrf = ''; }
      delete result.csrf;
      return { status: response.status, data: result };
    } catch { return { status: 503, data: { error: { code: 'AUTH_UNAVAILABLE', message: 'No se pudo contactar con el servicio de acceso.' } } }; }
  };
  client.clearSession=()=>{cookie='';csrf='';};return client;
}
module.exports = { createAuthClient };
