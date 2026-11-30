<?php
declare(strict_types=1);
namespace VetCare;
use PDO;

/** Conserva ambas ramas cuando una operación offline no parte de la versión visible. */
function recordSyncConflict(PDO $db,string $type,string $id,string $operation,array $actor,int $baseVersion,int $displacedVersion,int $winningVersion,array $displaced,array $winner,string $policy='server_commit_order_lww_v1'): array {
    $created=time();
    $db->prepare('INSERT INTO vc_sync_conflicts(entity_type,entity_id,operation_id,actor_id,base_version,displaced_version,winning_version,policy,displaced_snapshot,winning_snapshot,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        ->execute([$type,$id,$operation,$actor['id'],$baseVersion,$displacedVersion,$winningVersion,$policy,json_encode($displaced,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR),json_encode($winner,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR),$created]);
    return ['detected'=>true,'policy'=>$policy,'baseVersion'=>$baseVersion,'displacedVersion'=>$displacedVersion,'winningVersion'=>$winningVersion];
}
function syncConflictPublic(array $row):array{
 return ['id'=>(int)$row['id'],'entityType'=>$row['entity_type'],'entityId'=>$row['entity_id'],'operationId'=>$row['operation_id'],'baseVersion'=>(int)$row['base_version'],'displacedVersion'=>(int)$row['displaced_version'],'winningVersion'=>(int)$row['winning_version'],'policy'=>$row['policy'],'displaced'=>json_decode($row['displaced_snapshot'],true,16,JSON_THROW_ON_ERROR),'winner'=>json_decode($row['winning_snapshot'],true,16,JSON_THROW_ON_ERROR),'createdAt'=>(int)$row['created_at'],'reviewedAt'=>$row['reviewed_at']===null?null:(int)$row['reviewed_at'],'reviewedByName'=>$row['reviewed_by_name']];
}
function listSyncConflicts(PDO $db,array $actor,array $query):array{
 requirePermission($actor,'users.manage');$page=$query['page']??'1';$state=$query['state']??'open';
 if(!is_string($page)||!ctype_digit($page)||(int)$page<1||(int)$page>10000||!in_array($state,['open','reviewed','all'],true))failAccess(422,'INVALID_FILTER');
 $where=$state==='all'?'':($state==='open'?' WHERE c.reviewed_at IS NULL':' WHERE c.reviewed_at IS NOT NULL');$offset=((int)$page-1)*20;
 $q=$db->query('SELECT c.*,u.name AS reviewed_by_name FROM vc_sync_conflicts c LEFT JOIN vc_auth_users u ON u.id=c.reviewed_by'.$where.' ORDER BY c.created_at DESC,c.id DESC LIMIT 21 OFFSET '.$offset);
 $rows=$q->fetchAll();return ['conflicts'=>array_map('VetCare\\syncConflictPublic',array_slice($rows,0,20)),'page'=>(int)$page,'hasMore'=>count($rows)>20];
}
function reviewSyncConflict(PDO $db,array $actor,array $input):array{
 requirePermission($actor,'users.manage');$id=$input['id']??null;if(!is_int($id)||$id<1)failAccess(422,'INVALID_SYNC_CONFLICT');
 $q=$db->prepare('SELECT id FROM vc_sync_conflicts WHERE id=? FOR UPDATE');$q->execute([$id]);if(!$q->fetch())failAccess(404,'SYNC_CONFLICT_NOT_FOUND');
 $db->prepare('UPDATE vc_sync_conflicts SET reviewed_at=?,reviewed_by=? WHERE id=?')->execute([time(),$actor['id'],$id]);audit($db,$actor['id'],'sync_conflict_reviewed',(string)$id);return ['reviewed'=>true,'id'=>$id];
}
