import {validateUserUploads} from './uploads.mjs';
import {clientError} from './errors.mjs';

export function draftIdentity(payload) {
  if(payload.analysis?.id)return 'analysis:'+payload.analysis.id;
  if(payload.draftOriginId)return 'draft:'+payload.draftOriginId;
  return JSON.stringify({fields:payload.fields||{},refs:payload.referenceIds||[],quick:payload.quickFiles||[],settings:payload.settings||{}});
}
export function distinctDrafts(items) {
  const seen=new Set();
  return items.filter(item=>{const key=draftIdentity(item.payload);if(seen.has(key))return false;seen.add(key);return true;});
}

export async function saveDraft(db,user,payload) {
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||JSON.stringify(payload).length>180000)throw clientError('草稿内容无效或过大');
  const ids=Array.isArray(payload.referenceIds)?payload.referenceIds:[];
  await validateUserUploads(db,user.id,ids);
  await validateUserUploads(db,user.id,(payload.quickFiles||[]).map(file=>file.id));
  if(!payload.clientSavedAt)payload={...payload,clientSavedAt:new Date().toISOString()};
  if(payload.completed&&payload.submitted){
    const previous=(await db.query('SELECT payload FROM project_drafts WHERE user_id=$1',[user.id])).rows[0]?.payload;
    if(previous?.draftOriginId)await db.query("UPDATE project_draft_archives SET payload=jsonb_set(payload,'{completed}','true'::jsonb) WHERE user_id=$1 AND (id=$2 OR payload->>'draftOriginId'=$2)",[user.id,previous.draftOriginId]);
    if(previous?.analysis?.id)await db.query("UPDATE project_draft_archives SET payload=jsonb_set(payload,'{completed}','true'::jsonb) WHERE user_id=$1 AND payload->'analysis'->>'id'=$2",[user.id,previous.analysis.id]);
  }
  await db.query("INSERT INTO project_drafts(user_id,payload) VALUES($1,$2::jsonb) ON CONFLICT(user_id) DO UPDATE SET payload=EXCLUDED.payload,updated_at=NOW() WHERE COALESCE(project_drafts.payload->>'clientSavedAt','')<=EXCLUDED.payload->>'clientSavedAt'",[user.id,JSON.stringify(payload)]);
  return {saved:true};
}
export async function getDraft(db,user) {
  const saved=(await db.query('SELECT payload,updated_at FROM project_drafts WHERE user_id=$1',[user.id])).rows[0];
  let draft=saved?.payload || null;
  let recovered=false;
  let pending=false;
  if(!draft?.analysis && !draft?.completed && (!draft || draft.pendingAnalysisRequestId || draft.referenceIds?.length)) {
    const paid=(await db.query("SELECT result,status FROM analysis_requests WHERE user_id=$1 AND (status='completed' OR status='running') AND ($2::text IS NULL OR id=$2) ORDER BY created_at DESC LIMIT 1",[user.id,draft?.pendingAnalysisRequestId?`${user.id}:${draft.pendingAnalysisRequestId}`:null])).rows[0];
    pending=paid?.status==='running';
    if(paid?.result?.id) {
      const analysis=(await db.query('SELECT * FROM material_analyses WHERE id=$1 AND user_id=$2 AND project_id IS NULL',[paid.result.id,user.id])).rows[0];
      const sameMaterials=!draft?.referenceIds?.length || draft.pendingAnalysisRequestId || JSON.stringify([...draft.referenceIds].sort())===JSON.stringify([...(analysis?.upload_ids||[])].sort());
      if(analysis && sameMaterials) {
        draft={...(draft||{}),analysis:{...analysis.plan,id:analysis.id,billing:paid.result.billing},referenceIds:analysis.upload_ids,pendingAnalysisRequestId:null};
        recovered=true;
      }
    }
  }
  if(!draft)return {draft:null,pending};
  if(draft.analysis?.id) {
    const own=(await db.query('SELECT id,project_id FROM material_analyses WHERE id=$1 AND user_id=$2',[draft.analysis.id,user.id])).rows[0];
    if(!own||own.project_id)draft={...draft,analysis:null};
  }
  const uploads=await validateUserUploads(db,user.id,draft.referenceIds||[]);
  return {draft, recovered,pending,updatedAt:saved?.updated_at,references:uploads.map(u=>({id:u.id,name:u.original_name,url:`/api/uploads/${encodeURIComponent(u.id)}/content`}))};
}
