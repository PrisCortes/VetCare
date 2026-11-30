const {pathToFileURL}=require('node:url');
function verifiedHttpsUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('VETCARE_APP_URL debe ser una URL HTTPS válida.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('VETCARE_APP_URL debe ser un origen HTTPS, sin ruta ni credenciales.');
  return url.origin;
}
function applicationRuntime(environment) {
  const source = environment.VETCARE_DEV_URL;
  if (source) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(source)) throw new Error('VETCARE_DEV_URL debe ser un origen local de desarrollo válido.');
    return { source, centralOrigin:source, mode: 'development' };
  }
  if (environment.VETCARE_APP_URL) {
    const centralOrigin=verifiedHttpsUrl(environment.VETCARE_APP_URL);
    if(environment.VETCARE_LOCAL_APP_PATH){
      if(typeof environment.VETCARE_LOCAL_APP_PATH!=='string'||environment.VETCARE_LOCAL_APP_PATH==='')throw new Error('No se encontró la interfaz local de VetCare.');
      return {source:pathToFileURL(environment.VETCARE_LOCAL_APP_PATH).href,centralOrigin,mode:'packaged-local'};
    }
    return { source:centralOrigin, centralOrigin, mode: 'central' };
  }
  throw new Error('Inicia desarrollo mediante npm run dev:desktop o configura VETCARE_APP_URL para la aplicación central.');
}
function packagedApplicationEnvironment(environment, configuration) {
  if (environment.VETCARE_APP_URL || !configuration || typeof configuration.appUrl !== 'string') return environment;
  return { ...environment, VETCARE_APP_URL: configuration.appUrl };
}
function desktopEnvironment(environment) {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => !key.startsWith('DB_') && !key.startsWith('OFFLINE_PRIVATE_KEY')));
}
module.exports = { applicationRuntime, packagedApplicationEnvironment, desktopEnvironment };
