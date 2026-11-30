import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { applicationRuntime, packagedApplicationEnvironment, desktopEnvironment } = createRequire(import.meta.url)('../desktop/runtime.cjs');

test('la aplicación distribuida solo acepta el origen HTTPS central', () => {
  assert.deepEqual(applicationRuntime({ VETCARE_APP_URL: 'https://vetcare.example/' }), { source: 'https://vetcare.example',centralOrigin:'https://vetcare.example', mode: 'central' });
  for (const value of ['http://vetcare.example', 'https://vetcare.example/app', 'https://user:secret@vetcare.example/', 'not-a-url']) assert.throws(() => applicationRuntime({ VETCARE_APP_URL: value }));
  assert.deepEqual(applicationRuntime({ VETCARE_DEV_URL: 'http://127.0.0.1:5173' }), { source: 'http://127.0.0.1:5173',centralOrigin:'http://127.0.0.1:5173', mode: 'development' });
  assert.deepEqual(applicationRuntime({ VETCARE_DEV_URL: 'http://127.0.0.1:5173', VETCARE_APP_URL: 'https://tu-origen-central.example/' }), { source: 'http://127.0.0.1:5173',centralOrigin:'http://127.0.0.1:5173', mode: 'development' });
});

test('el lanzador central no entrega secretos de base ni llave offline a Electron', () => {
  assert.deepEqual(desktopEnvironment({ DB_HOST: 'private', DB_PASSWORD: 'secret', OFFLINE_PRIVATE_KEY: 'private-key', OFFLINE_PRIVATE_KEY_BASE64: 'private-key-base64', VETCARE_APP_URL: 'https://vetcare.example/', PATH: 'allowed' }), { VETCARE_APP_URL: 'https://vetcare.example/', PATH: 'allowed' });
});

test('el ejecutable carga su interfaz local y conserva el origen HTTPS central para la API',()=>{
 const runtime=applicationRuntime({VETCARE_APP_URL:'https://vetcare.example/',VETCARE_LOCAL_APP_PATH:'C:\\VetCare\\dist\\index.html'});
 assert.equal(runtime.mode,'packaged-local');assert.equal(runtime.centralOrigin,'https://vetcare.example');assert.match(runtime.source,/^file:\/\/\//);
});

test('la distribución usa únicamente su origen HTTPS público y permite sustituirlo al probar', () => {
  assert.deepEqual(packagedApplicationEnvironment({}, { appUrl: 'https://vet-care-sooty.vercel.app' }), { VETCARE_APP_URL: 'https://vet-care-sooty.vercel.app' });
  assert.deepEqual(packagedApplicationEnvironment({ VETCARE_APP_URL: 'https://staging.example' }, { appUrl: 'https://vet-care-sooty.vercel.app' }), { VETCARE_APP_URL: 'https://staging.example' });
  assert.deepEqual(packagedApplicationEnvironment({}, {}), {});
});
