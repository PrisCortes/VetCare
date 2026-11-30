import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {generateKeyPairSync,sign,randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,readdirSync,readFileSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {root,phpCommand} from '../scripts/environment.mjs';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const require=createRequire(import.meta.url),{encrypt,decrypt,verifyLease}=require('../desktop/offline-crypto.cjs'),{openOfflineStore}=require('../desktop/offline-store.cjs'),{offlineAction}=require('../desktop/offline-domain.cjs'),{createOfflineVault}=require('../desktop/offline-vault.cjs');
const pair=generateKeyPairSync('rsa',{modulusLength:2048}),issuer='http://127.0.0.1:5173',user={id:'a'.repeat(32),name:'Cuenta A',username:'test-a',role:'veterinario',active:true};
function fixture(t){const parent=join(root,'storage','test-offline');mkdirSync(parent,{recursive:true});const dir=mkdtempSync(join(parent,'case-'));t.after(()=>{assert.ok(resolve(dir).startsWith(resolve(parent)+sep));rmSync(dir,{recursive:true,force:true});});return dir;}
function lease(deviceId,at,identity=user){const payload=Buffer.from(JSON.stringify({schema:1,issuer,deviceId,user:identity,permissions:['clinical.read','clinical.write'],issuedAt:Math.floor(at/1000),expiresAt:Math.floor(at/1000)+24*3600})).toString('base64url');return {payload,signature:sign('RSA-SHA256',Buffer.from(payload),pair.privateKey).toString('base64url')};}
const publicKey=pair.publicKey.export({format:'pem',type:'spki'});
test('sin protección del sistema operativo no se habilita almacenamiento de claves en claro',async t=>{const dir=fixture(t);await assert.rejects(()=>createOfflineVault({directory:dir,publicKey,issuer,protector:{available:async()=>false}}));assert.equal(readdirSync(dir).length,0);});
test('firma PHP interoperable con la verificación de Electron/Node',t=>{
 const dir=fixture(t),path=join(dir,'test-private.pem');writeFileSync(path,pair.privateKey.export({format:'pem',type:'pkcs8'}));const deviceId=randomUUID(),php=phpCommand();
 const code=`require 'server/auth.php';require 'server/owners.php';require 'server/offline.php';$actor=json_decode(stream_get_contents(STDIN),true,8,JSON_THROW_ON_ERROR);$actor['authenticated_at']=time();echo json_encode(\\VetCare\\issueOfflineLease($actor,$argv[1]),JSON_THROW_ON_ERROR);`;
 const result=spawnSync(php.binary,[...php.args,'-r',code,deviceId],{cwd:root,encoding:'utf8',windowsHide:true,input:JSON.stringify(user),env:{...process.env,APP_ORIGIN:issuer,OFFLINE_PRIVATE_KEY_BASE64:readFileSync(path).toString('base64')}});assert.equal(result.status,0,result.stderr);assert.equal(result.stderr,'');assert.equal(verifyLease(JSON.parse(result.stdout),publicKey,{issuer,deviceId}).user.id,user.id);
});
test('cifrado local autentica contenido y cuenta; no acepta alteración ni otra clave',()=>{const key=randomBytes(32),data=encrypt(key,{name:'privado'},'account-a');assert.deepEqual(decrypt(key,data,'account-a'),{name:'privado'});assert.throws(()=>decrypt(key,data,'account-b'));assert.throws(()=>decrypt(randomBytes(32),data,'account-a'));const altered=JSON.parse(data);altered.tag=randomBytes(16).toString('base64');assert.throws(()=>decrypt(key,JSON.stringify(altered),'account-a'));});
test('permiso firmado rechaza equipo, emisor, firma y expiración incorrectos',()=>{const now=Date.now(),deviceId=randomUUID(),token=lease(deviceId,now);assert.equal(verifyLease(token,publicKey,{issuer,deviceId,now:now/1000}).user.id,user.id);assert.throws(()=>verifyLease(token,publicKey,{issuer,deviceId:randomUUID()}));assert.throws(()=>verifyLease(token,publicKey,{issuer:'https://other.example',deviceId}));assert.throws(()=>verifyLease({...token,payload:token.payload+'A'},publicKey,{issuer,deviceId}));assert.throws(()=>verifyLease(token,publicKey,{issuer,deviceId,now:now/1000+24*3600+1}));});
test('SQLite: propietarios, pacientes y consulta persisten con cola atómica e idempotencia',async t=>{
 const dir=fixture(t),originalKey=randomBytes(32);let store=openOfflineStore(dir,Buffer.from(originalKey),user.id);
  const input={operationId:randomUUID(),name:'PERSONA_PRIVADA_T25',phone:'00123',address:'Domicilio local',locality:'Localidad local'};const owner=(await offlineAction(store,user,'createOwner',input)).owner;
 assert.equal((await offlineAction(store,user,'createOwner',input)).owner.id,owner.id);assert.equal(store.pendingCount(),1);await assert.rejects(()=>offlineAction(store,user,'createOwner',{...input,name:'otra'}));
  const patient=(await offlineAction(store,user,'createPatient',{operationId:randomUUID(),name:'Paciente privado',species:'Cabra',ownerId:owner.id})).patient;
 const carnet=await offlineAction(store,user,'carnet',{patientId:patient.id});assert.deepEqual(carnet,{patient:{...patient,ownerAddress:'Domicilio local',ownerLocality:'Localidad local'},events:[],hasMoreEvents:false,local:true});
 const consultation=(await offlineAction(store,user,'createConsultation',{operationId:randomUUID(),kind:'consulta',patientId:patient.id,patientVersion:1,date:'2026-01-01',reason:'Revisión local',weight:'0,001'})).consultation;
 assert.equal(consultation.weight,1);assert.equal(store.pendingCount(),3);await assert.rejects(()=>offlineAction(store,user,'updateOwner',{...owner,operationId:randomUUID(),active:false}));assert.equal(store.pendingCount(),3);
 assert.throws(()=>store.mutate('createOwner',{operationId:randomUUID()},'owners',()=>({row:{id:randomUUID(),name:1n},result:{}})));assert.equal(store.pendingCount(),3);
 store.close();for(const file of readdirSync(dir))assert.ok(!readFileSync(join(dir,file)).includes(Buffer.from('PERSONA_PRIVADA_T25')));
 store=openOfflineStore(dir,Buffer.from(originalKey),user.id);assert.equal(store.get('owners',owner.id).phone,'00123');assert.equal(store.get('consultations',consultation.id).reason,'Revisión local');assert.equal(store.pendingCount(),3);assert.equal(store.seed({owners:[],patients:[],consultations:[]}),false);store.close();assert.throws(()=>openOfflineStore(dir,randomBytes(32),'b'.repeat(32)));
});
test('SQLite: vacunas y desparasitaciones se guardan, consultan y sincronizan como pendientes locales',async t=>{
 const store=openOfflineStore(fixture(t),randomBytes(32),user.id);
 const owner=(await offlineAction(store,user,'createOwner',{operationId:randomUUID(),name:'Propietario sanitario'})).owner;
 const patient=(await offlineAction(store,user,'createPatient',{operationId:randomUUID(),ownerId:owner.id,name:'Paciente sanitario',species:'Perro'})).patient;
 const vaccine=await offlineAction(store,user,'createSanitaryEvent',{operationId:randomUUID(),kind:'vacuna',patientId:patient.id,patientVersion:1,date:'2026-11-29',product:'Vacuna local',application:'Refuerzo',nextDate:'2027-11-29'});
 const deworming=await offlineAction(store,user,'createSanitaryEvent',{operationId:randomUUID(),kind:'desparasitacion',patientId:patient.id,patientVersion:1,date:'2026-11-29',product:'Desparasitación local',weight:'3.500',nextDate:''});
 const corrected=await offlineAction(store,user,'updateSanitaryEvent',{operationId:randomUUID(),id:vaccine.event.id,version:1,kind:'vacuna',patientId:patient.id,patientVersion:1,date:'2026-11-29',product:'Vacuna local corregida',application:'Refuerzo',nextDate:'2027-11-29'});
 assert.equal(vaccine.saved,true);assert.equal(deworming.event.weight,3500);assert.equal(corrected.event.version,2);assert.equal(store.pendingCount(),5);
 const listed=await offlineAction(store,user,'sanitaryEvents',{patientId:patient.id,kind:'vacuna',page:'1'});assert.equal(listed.events[0].id,vaccine.event.id);
 const history=await offlineAction(store,user,'history',{patientId:patient.id});assert.deepEqual(history.sanitaryTotals,{vaccinations:1,dewormings:1});assert.equal(history.sanitaryEvents.length,2);
 const carnet=await offlineAction(store,user,'carnet',{patientId:patient.id});assert.equal(carnet.events.length,2);store.close();
});
test('T36: cada consulta offline conserva snapshot cifrado y copia independiente verificable',async t=>{
 const dir=fixture(t),key=randomBytes(32),store=openOfflineStore(dir,Buffer.from(key),user.id);
 const owner=(await offlineAction(store,user,'createOwner',{operationId:randomUUID(),name:'Propietario snapshot'})).owner;
 const patient=(await offlineAction(store,user,'createPatient',{operationId:randomUUID(),ownerId:owner.id,name:'Paciente snapshot',species:'Perro'})).patient;
 const saved=await offlineAction(store,user,'createConsultation',{operationId:randomUUID(),kind:'consulta',patientId:patient.id,patientVersion:1,date:'2026-01-01',reason:'Motivo recuperable'});
 assert.equal(saved.snapshot.state,'logical_confirmed');assert.equal(store.snapshots().length,1);assert.deepEqual(store.materializeSnapshots(),{verified:1,pending:0,total:1});
 const snapshot=store.snapshots()[0],file=join(dir,'snapshots',snapshot.id+'.snapshot');assert.equal(snapshot.state,'copy_verified');assert.ok(!readFileSync(file).includes(Buffer.from('Motivo recuperable')));assert.deepEqual(store.verifySnapshots(),{verified:1,invalid:0,total:1});
 writeFileSync(file,'contenido alterado');assert.deepEqual(store.verifySnapshots(),{verified:0,invalid:1,total:1});assert.equal(store.snapshots()[0].state,'copy_pending');assert.deepEqual(store.materializeSnapshots(),{verified:1,pending:0,total:1});assert.equal(store.snapshots()[0].state,'copy_verified');store.close();
});
test('una copia cifrada alterada no revela el error técnico de descifrado',async t=>{
 const dir=fixture(t),key=randomBytes(32),store=openOfflineStore(dir,Buffer.from(key),user.id);
 const owner=(await offlineAction(store,user,'createOwner',{operationId:randomUUID(),name:'Propietario protegido'})).owner;
 const patient=(await offlineAction(store,user,'createPatient',{operationId:randomUUID(),ownerId:owner.id,name:'Paciente protegido',species:'Perro'})).patient;
 const saved=await offlineAction(store,user,'createConsultation',{operationId:randomUUID(),kind:'consulta',patientId:patient.id,patientVersion:1,date:'2026-01-01',reason:'Consulta protegida'});store.materializeSnapshots();
 const file=join(dir,'snapshots',saved.snapshot.id+'.snapshot');writeFileSync(file,'contenido alterado');assert.throws(()=>store.previewSnapshot(saved.snapshot.id),/La copia de recuperación no es válida/);store.close();
});
test('T37: restaura una copia verificada como nueva revisión sin borrar la historia',async t=>{
 const dir=fixture(t),key=randomBytes(32),store=openOfflineStore(dir,Buffer.from(key),user.id);
 const owner=(await offlineAction(store,user,'createOwner',{operationId:randomUUID(),name:'Propietario restauración'})).owner;
 const patient=(await offlineAction(store,user,'createPatient',{operationId:randomUUID(),ownerId:owner.id,name:'Paciente restauración',species:'Gato'})).patient;
 const created=await offlineAction(store,user,'createConsultation',{operationId:randomUUID(),kind:'consulta',patientId:patient.id,patientVersion:1,date:'2026-01-01',reason:'Versión protegida'});store.materializeSnapshots();
 let pending=store.nextPending();store.confirmPending(pending.operationId,owner);pending=store.nextPending();store.confirmPending(pending.operationId,patient);pending=store.nextPending();store.confirmPending(pending.operationId,{...created.consultation,version:1});
 const corrected=await offlineAction(store,user,'updateConsultation',{operationId:randomUUID(),kind:'consulta',id:created.consultation.id,version:1,patientId:patient.id,patientVersion:1,date:'2026-01-01',reason:'Cambio posterior'});store.materializeSnapshots();
 pending=store.nextPending();store.confirmPending(pending.operationId,{...corrected.consultation,version:2});
 const preview=store.previewSnapshot(created.snapshot.id);assert.equal(preview.canRestore,true);assert.equal(preview.consultation.reason,'Versión protegida');assert.equal(preview.current.reason,'Cambio posterior');
 const restored=store.restoreSnapshot(created.snapshot.id,user);assert.equal(restored.restoredFrom,created.snapshot.id);assert.equal(restored.consultation.version,3);assert.equal(restored.consultation.reason,'Versión protegida');assert.equal(store.versions('consultations',created.consultation.id).length,3);assert.equal(store.nextPending().operation.action,'restoreConsultation');assert.deepEqual(store.materializeSnapshots(),{verified:1,pending:0,total:1});store.close();
});
test('bóveda: desbloqueo tras reinicio, aislamiento, inactividad y vencimiento sin borrar pendientes',async t=>{
 const dir=fixture(t),osKey=randomBytes(32);let now=Date.now();
 // Protector simulado para prueba portable; no acredita DPAPI real.
 const protector={available:async()=>true,encrypt:async value=>Buffer.from(encrypt(osKey,value,'vault-test')),decrypt:async value=>decrypt(osKey,value.toString(),'vault-test')};
 let vault=await createOfflineVault({directory:dir,publicKey,issuer,protector,clock:()=>now});
 await vault.prepare({lease:lease(vault.deviceId,now),owners:[],patients:[],consultations:[],authors:[]},'clave-local-separada');await vault.unlock(user.id,'clave-local-separada');let context=await vault.access();await offlineAction(context.store,context.user,'createOwner',{operationId:randomUUID(),name:'Pendiente conservado'});vault.close();
 vault=await createOfflineVault({directory:dir,publicKey,issuer,protector,clock:()=>now});await assert.rejects(()=>vault.unlock(user.id,'incorrecta'));await vault.unlock(user.id,'clave-local-separada');assert.equal((await vault.access()).store.pendingCount(),1);
 now+=15*60000;await assert.rejects(()=>vault.access(false));await vault.unlock(user.id,'clave-local-separada');now+=24*3600*1000;await assert.rejects(()=>vault.access());
 const renewed=await vault.prepare({lease:lease(vault.deviceId,now),owners:[],patients:[],consultations:[],authors:[]},'clave-local-renovada');assert.equal(renewed.pendingPreserved,true);await vault.unlock(user.id,'clave-local-renovada');assert.equal((await vault.access()).store.pendingCount(),1);vault.lock();
 const other={...user,id:'b'.repeat(32),name:'Cuenta B'};await vault.prepare({lease:lease(vault.deviceId,now,other),owners:[],patients:[],consultations:[],authors:[]},'clave-local-cuenta-b');await vault.unlock(other.id,'clave-local-cuenta-b');assert.equal((await vault.access()).store.pendingCount(),0);vault.lock();await vault.unlock(user.id,'clave-local-renovada');assert.equal((await vault.access()).store.all('owners')[0].name,'Pendiente conservado');now-=300000;await assert.rejects(()=>vault.access());vault.close();
});
test('controlador: no usa red en modo local, bloquea administración y conserva pendientes al reiniciar',async t=>{
 const {createOfflineController}=require('../desktop/offline-controller.cjs'),dir=fixture(t),osKey=randomBytes(32),calls=[];
 const safeStorage={isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async value=>Buffer.from(encrypt(osKey,value,'os-test')),decryptStringAsync:async value=>decrypt(osKey,value.toString(),'os-test')};
 const remote=async(action,data)=>{calls.push(action);if(action==='offlineBootstrap')return {status:200,data:{lease:lease(data.deviceId,Date.now()),owners:[],patients:[],consultations:[],authors:[]}};return {status:200,data:{user}};};remote.clearSession=()=>{};
 let controller=createOfflineController({directory:dir,origin:issuer,remote,safeStorage,trustedPublicKey:publicKey});
 assert.equal((await controller.command('prepare',{password:'clave-local-separada'})).ok,true);assert.equal((await controller.command('unlock',{id:user.id,password:'clave-local-separada'})).ok,true);const networkCount=calls.length;
 assert.equal((await controller.route('createOwner',{operationId:randomUUID(),name:'Sin conexión'})).data.local,true);assert.equal((await controller.route('owners')).data.owners[0].name,'Sin conexión');assert.equal((await controller.route('users')).status,403);assert.equal(calls.length,networkCount);await controller.route('logout');controller.close();
 controller=createOfflineController({directory:dir,origin:issuer,remote,safeStorage,trustedPublicKey:publicKey});assert.equal((await controller.command('unlock',{id:user.id,password:'clave-local-separada'})).ok,true);assert.equal((await controller.command('status')).pending,1);controller.close();
});
test('cola: migra T25, conserva orden, recupera envío interrumpido y bloquea sin borrar',async t=>{
 const dir=fixture(t),legacy=new DatabaseSync(join(dir,'clinical.sqlite'));legacy.exec("CREATE TABLE local_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT; CREATE TABLE entities(kind TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id)) STRICT; CREATE TABLE versions(kind TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,id,revision)) STRICT; CREATE TABLE pending(seq INTEGER PRIMARY KEY AUTOINCREMENT,operation_id TEXT UNIQUE NOT NULL,hash TEXT NOT NULL,payload TEXT NOT NULL,result TEXT NOT NULL) STRICT;");legacy.prepare('INSERT INTO local_meta VALUES(?,?)').run('schema','1');legacy.close();
 const originalKey=randomBytes(32);let store=openOfflineStore(dir,Buffer.from(originalKey),user.id);assert.deepEqual(store.pendingSummary(),{total:0,queued:0,sending:0,retry:0,blocked:0});const operationId=randomUUID();await offlineAction(store,user,'createOwner',{operationId,name:'Pendiente ordenado'});assert.deepEqual(store.pendingSummary(),{total:1,queued:1,sending:0,retry:0,blocked:0});const first=store.nextPending(1000);assert.equal(first.operationId,operationId);assert.equal(first.operation.action,'createOwner');const sending=store.beginPending(operationId,1000);assert.equal(sending.state,'sending');assert.equal(sending.attempts,1);store.close();
 store=openOfflineStore(dir,Buffer.from(originalKey),user.id);let entry=store.pendingEntries()[0];assert.equal(entry.state,'retry');assert.equal(entry.attempts,1);assert.match(entry.lastError,/interrumpió/);assert.equal(store.nextPending(Date.now()+1).operationId,operationId);store.blockPending(operationId,'El servidor rechazó la operación.');entry=store.pendingEntries()[0];assert.equal(entry.state,'blocked');assert.match(entry.lastError,/rechazó/);assert.deepEqual(store.pendingSummary(),{total:1,queued:0,sending:0,retry:0,blocked:1});assert.throws(()=>store.beginPending(operationId));store.close();
});
test('sincronización: confirma una operación durable sin recrearla',async t=>{
 const {createOfflineController}=require('../desktop/offline-controller.cjs'),dir=fixture(t),osKey=randomBytes(32),calls=[];const safeStorage={isAsyncEncryptionAvailable:async()=>true,encryptStringAsync:async value=>Buffer.from(encrypt(osKey,value,'os-test')),decryptStringAsync:async value=>decrypt(osKey,value.toString(),'os-test')};
 const remote=async(action,data)=>{calls.push([action,data]);if(action==='offlineBootstrap')return {status:200,data:{lease:lease(data.deviceId,Date.now()),owners:[],patients:[],consultations:[],authors:[]}};if(action==='login')return {status:200,data:{user}};if(action==='syncPush'){const operation=data.operations[0],input=operation.input;return {status:200,data:{results:[{operationId:input.operationId,status:'applied',entityType:'owner',entity:{id:operation.entityId,name:input.name,phone:input.phone??'',address:input.address??'',locality:input.locality??'',active:true,version:1,updatedAt:1}}]}};}return {status:200,data:{ok:true}};};remote.clearSession=()=>{};
 const controller=createOfflineController({directory:dir,origin:issuer,remote,safeStorage,trustedPublicKey:publicKey});assert.equal((await controller.command('prepare',{password:'clave-local-separada'})).ok,true);assert.equal((await controller.command('unlock',{id:user.id,password:'clave-local-separada'})).ok,true);assert.equal((await controller.route('createOwner',{operationId:randomUUID(),name:'Para sincronizar'})).status,200);await controller.route('logout');const login=await controller.route('login',{username:'test-a',password:'central'});assert.equal(login.data.sync.applied,1);assert.equal(calls.filter(([action])=>action==='syncPush').length,1);assert.equal((await controller.command('unlock',{id:user.id,password:'clave-local-separada'})).ok,true);assert.equal((await controller.command('status')).pending,0);controller.close();
});
