<?php
declare(strict_types=1);
namespace VetCare;
use PDO;

function syncClientChangedAt(array $operation,bool $required=true):int{
 $value=$operation['createdAt']??null;
 if($value===null&&!$required)return time()*1000;
 if(!is_string($value)||!preg_match('/\A(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3})Z\z/D',$value,$parts))failAccess(422,'INVALID_SYNC_TIMESTAMP');
 $date=\DateTimeImmutable::createFromFormat('!Y-m-d\\TH:i:s',$parts[1],new \DateTimeZone('UTC'));
 if(!$date||$date->format('Y-m-d\\TH:i:s')!==$parts[1]||$date->getTimestamp()>time()+300)failAccess(422,'INVALID_SYNC_TIMESTAMP');
 return $date->getTimestamp()*1000+(int)$parts[2];
}
function syncClockType(string $type):string{return $type==='sanitaryEvent'?'sanitary':$type;}
function syncEntityClock(PDO $db,string $type,string $id):?array{
 $q=$db->prepare('SELECT client_changed_at,operation_id FROM vc_sync_entity_clocks WHERE entity_type=? AND entity_id=? FOR UPDATE');$q->execute([syncClockType($type),$id]);return $q->fetch()?:null;
}
function syncStoreEntityClock(PDO $db,string $type,string $id,int $changedAt,string $operationId):void{
 $q=$db->prepare('INSERT INTO vc_sync_entity_clocks(entity_type,entity_id,client_changed_at,operation_id,updated_at) VALUES(?,?,?,?,?) ON DUPLICATE KEY UPDATE client_changed_at=VALUES(client_changed_at),operation_id=VALUES(operation_id),updated_at=VALUES(updated_at)');$q->execute([syncClockType($type),$id,$changedAt,$operationId,time()]);
}
function syncCurrentEntity(PDO $db,string $type,string $id,?string $kind=null):?array{
 if($type==='owner'){$q=$db->prepare('SELECT o.*,a.username AS portal_username FROM vc_owners o LEFT JOIN vc_owner_accounts a ON a.owner_id=o.id WHERE o.id=? FOR UPDATE');$q->execute([$id]);$row=$q->fetch();return $row?publicOwner($row):null;}
 if($type==='patient'){$q=$db->prepare('SELECT p.*,o.name AS owner_name FROM vc_patients p JOIN vc_owners o ON o.id=p.owner_id WHERE p.id=? FOR UPDATE');$q->execute([$id]);$row=$q->fetch();return $row?publicPatient($row):null;}
 if($type==='consultation'){$q=$db->prepare('SELECT * FROM vc_consultations WHERE id=? FOR UPDATE');$q->execute([$id]);$row=$q->fetch();return $row?publicConsultation($row):null;}
 if($type==='sanitaryEvent'&&in_array($kind,['vacuna','desparasitacion'],true)){[$table]=sanitaryTables($kind);$q=$db->prepare('SELECT * FROM '.$table.' WHERE id=? FOR UPDATE');$q->execute([$id]);$row=$q->fetch();return $row?publicSanitaryEvent($row,$kind):null;}
 return null;
}
function syncIncomingSnapshot(array $input):array{
 unset($input['operationId'],$input['portalPassword']);return $input;
}
function syncSuperseded(PDO $db,array $actor,array $operation,string $type,array $current,string $policy='client_created_at_lww_deterministic_v2'):array{
 $input=$operation['input'];$operationId=$input['operationId'];
 $q=$db->prepare('SELECT id FROM vc_sync_conflicts WHERE operation_id=?');$q->execute([$operationId]);
 if(!$q->fetch())recordSyncConflict($db,syncClockType($type),$operation['entityId'],$operationId,$actor,(int)$input['version'],(int)$input['version'],(int)$current['version'],syncIncomingSnapshot($input),$current,$policy);
 return ['operationId'=>$operationId,'status'=>'superseded','entityType'=>$type,'entity'=>$current];
}
function syncRecordUnresolved(PDO $db,array $actor,array $operation,string $reason):void{
 $input=$operation['input']??[];$patientId=$input['patientId']??null;$operationId=$input['operationId']??null;
 if($reason!=='PATIENT_CONTEXT_CHANGED'||!is_string($patientId)||!is_string($operationId))return;
 $current=syncCurrentEntity($db,'patient',$patientId);if(!$current)return;
 $q=$db->prepare('SELECT id FROM vc_sync_conflicts WHERE operation_id=?');$q->execute([$operationId]);if($q->fetch())return;
 recordSyncConflict($db,'patient',$patientId,$operationId,$actor,(int)($input['patientVersion']??0),(int)$current['version'],(int)$current['version'],['reason'=>$reason,'operation'=>syncIncomingSnapshot($input)],$current,'manual_review_required_v1');
}
function syncOperation(PDO $db,array $actor,array $operation):array{
 $action=$operation['action']??null;$input=$operation['input']??null;$entityId=$operation['entityId']??null;
 if(!is_string($action)||!is_array($input)||array_is_list($input)||!is_string($entityId))failAccess(422,'INVALID_SYNC_OPERATION');
 requireUuid($entityId);$create=str_starts_with($action,'create');$update=str_starts_with($action,'update');$restore=$action==='restoreConsultation';
 $map=['createOwner'=>['owner',true],'updateOwner'=>['owner',false],'createPatient'=>['patient',true],'updatePatient'=>['patient',false],'createConsultation'=>['consultation',true],'updateConsultation'=>['consultation',false],'restoreConsultation'=>['consultation',false],'createSanitaryEvent'=>['sanitaryEvent',true],'updateSanitaryEvent'=>['sanitaryEvent',false]];
 if(!isset($map[$action])||(!$create&&!$update&&!$restore))failAccess(422,'INVALID_SYNC_OPERATION');[$type,$create]=$map[$action];
 if(!$create&&($input['id']??null)!==$entityId)failAccess(422,'INVALID_SYNC_OPERATION');
 $clientChangedAt=syncClientChangedAt($operation,!$create);$kind=$type==='sanitaryEvent'?($input['kind']??null):null;
 if($type==='sanitaryEvent'&&!in_array($kind,['vacuna','desparasitacion'],true))failAccess(422,'INVALID_SYNC_OPERATION');
 if(!$create){
  $current=syncCurrentEntity($db,$type,$entityId,$kind);
  if($current){$clock=syncEntityClock($db,$type,$entityId);$currentChangedAt=$clock?(int)$clock['client_changed_at']:(int)$current['updatedAt']*1000;$currentOperation=$clock['operation_id']??'';$incomingOperation=$input['operationId'];
   if($clientChangedAt<$currentChangedAt||($clientChangedAt===$currentChangedAt&&$currentOperation!==''&&strcmp($incomingOperation,$currentOperation)<0))return syncSuperseded($db,$actor,$operation,$type,$current);
  }
 }
 $result=match($type){
  'owner'=>saveOwner($db,$actor,$input,$create,$create?$entityId:null,!$create,'client_created_at_lww_deterministic_v2'),
  'patient'=>savePatient($db,$actor,$input,$create,$create?$entityId:null,!$create,'client_created_at_lww_deterministic_v2'),
  'consultation'=>saveConsultation($db,$actor,$input,$create,$create?$entityId:null,!$create,'client_created_at_lww_deterministic_v2'),
  'sanitaryEvent'=>saveSanitaryEvent($db,$actor,$input,$create,$create?$entityId:null,!$create,'client_created_at_lww_deterministic_v2'),
 };
 if(in_array($type,['consultation','sanitaryEvent'],true)){
  if($result['saved']!==true)failAccess(422,'INVALID_ATTENTION');$entity=$type==='consultation'?$result['consultation']:$result['event'];
 }else $entity=$result;
 syncStoreEntityClock($db,$type,$entityId,$clientChangedAt,$input['operationId']);
 return ['operationId'=>$input['operationId'],'status'=>'applied','entityType'=>$type,'entity'=>$entity];
}
function syncPush(PDO $db,array $actor,array $body):array{
 requirePermission($actor,'clinical.write');$operations=$body['operations']??null;
 if(!is_array($operations)||!array_is_list($operations)||count($operations)<1||count($operations)>25)failAccess(422,'INVALID_SYNC_BATCH');
 $results=[];
 foreach($operations as $operation){
  if(!is_array($operation)||array_is_list($operation))failAccess(422,'INVALID_SYNC_OPERATION');$operationId=$operation['input']['operationId']??null;if(!is_string($operationId))failAccess(422,'INVALID_SYNC_OPERATION');requireUuid($operationId);
  $lockName='vc_sync_'.$operationId;$q=$db->prepare('SELECT GET_LOCK(?,5)');$q->execute([$lockName]);if((int)$q->fetchColumn()!==1){$results[]=['operationId'=>$operationId,'status'=>'retry','code'=>'TRY_AGAIN','message'=>'El servidor está ocupado; se reintentará.'];continue;}
  try{$db->beginTransaction();$result=syncOperation($db,$actor,$operation);$db->commit();$results[]=$result;}
  catch(AccessError $error){if($db->inTransaction())$db->rollBack();try{$db->beginTransaction();syncRecordUnresolved($db,$actor,$operation,$error->reason);$db->commit();}catch(\Throwable){if($db->inTransaction())$db->rollBack();}$results[]=['operationId'=>$operationId,'status'=>'blocked','code'=>$error->reason,'message'=>'La operación requiere revisión antes de reenviarse.'];}
  catch(\Throwable $error){if($db->inTransaction())$db->rollBack();throw $error;}
  finally{$q=$db->prepare('SELECT RELEASE_LOCK(?)');$q->execute([$lockName]);}
 }
 return ['results'=>$results];
}
