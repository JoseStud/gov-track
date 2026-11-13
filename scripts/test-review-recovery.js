// Called only by test-database.js against its disposable Postgres instance.
const assert = require('node:assert/strict');
const {configure, archivedPayload, recover} = require('./recover-video-metadata');
module.exports = async function reviewRecovery({run, workflow, node, body, senado}) {
 await run('BEGIN');
 try {
  const env = {LLM_BASE_URL: 'http://mock', LLM_MODEL: 'primary', LLM_FALLBACK_MODELS: ' fallback, '};
  let d = (await run(`INSERT INTO documents(body_id,source,source_id,source_url,file_url,title,modified_at)
    VALUES($1,'review','fallback','https://source','https://file','Plenaria 24 de septiembre de 2026','2026-09-01') RETURNING *`, [body])).rows[0];
  const get = async () => (await run('SELECT * FROM documents WHERE id=$1', [d.id])).rows[0];
  const extraction = async () => {
   await run("UPDATE documents SET locked_by='wf-extract:regression',locked_at=now() WHERE id=$1", [d.id]);
   await workflow('wf-extract','Guardar extracción',{...d,sha256:'review-bytes',text:'Proyecto de Ley 999 de 2026 primer debate',doc_type:'agenda'}, {}, env);
  };
  const rebuild = async () => {
   await run("UPDATE documents SET locked_by='wf-bills:regression',locked_at=now() WHERE id=$1", [d.id]);
   await workflow('wf-bills','Guardar proyectos y sesión',{...await get(),doc_type:'agenda',
    bills:[{numero:'PL-999-2026',titulo:'Por el cual se prueba recuperación',stage:'primer debate',event_date:'2026-09-24'}],
    session_date:'2026-09-24',corporation:'plenaria'}, {}, env);
  };
  await extraction();
  await run("UPDATE documents SET locked_by='wf-summarize:regression',locked_at=now() WHERE id=$1", [d.id]);
  const base = {subject_type:'document',subject_id:d.id,source_revision:1,input_sha256:'review-bytes',model:'fallback',chunk_total:1,title:d.title,
    truncated:false,chars_total:20,chars_covered:20};
  await workflow('wf-summarize','Guardar fragmento',{...base,chunk_index:1,partial:{tl_dr:'fallback'},token_count:1},{},env);
  await workflow('wf-summarize','Guardar resumen idempotente',{...base,tl_dr:'fallback',bullets:[],entities:{},token_count:1,metadata:{}},{},env);
  await rebuild();
  const summaries = (await run('SELECT to_jsonb(s) AS value FROM summaries s WHERE subject_id=$1',[d.id])).rows;
  await workflow('wf-ingest-wp','Guardar documentos y cursor',{body_id:body,source:'review',documents:[{
    source_id:'fallback',source_url:'https://source',file_url:'https://file',title:d.title,modified_at:'2026-09-02',metadata:{}}],
    last_seen_at:'2026-09-02',last_seen_id:1}, {}, env);
  d = await get(); assert.equal(d.source_revision,2); assert.equal(d.status,'new');
  assert.equal((await run('SELECT count(*)::int n FROM bill_events WHERE document_id=$1',[d.id])).rows[0].n,0);
  assert.equal((await run('SELECT agenda_document_id FROM sessions WHERE body_id=$1',[body])).rows[0].agenda_document_id,null);
  await extraction(); assert.equal((await get()).status,'summarized');
  await rebuild();
  assert.equal((await run('SELECT count(*)::int n FROM bill_events WHERE document_id=$1',[d.id])).rows[0].n,1);
  assert.equal((await run('SELECT agenda_document_id FROM sessions WHERE body_id=$1',[body])).rows[0].agenda_document_id,d.id);
  // Reproduce the stranded state, with exhausted attempts. Repair runs even when all
  // models are cooling down; no claim or checkpoint/model operation is needed.
  await run("SELECT provider_rate_limited('llm:primary','per day'); SELECT provider_rate_limited('llm:fallback','per day')");
  await run("UPDATE documents SET status='extracted',attempts=3,error_message='old error',last_failed_at=now() WHERE id=$1",[d.id]);
  const claim = async (e=env) => workflow('wf-summarize','Reclamar documento extraído',{}, {},e);
  await claim(); let fixed = await get();
  assert.equal(fixed.status,'summarized'); assert.equal(fixed.attempts,0); assert.equal(fixed.error_message,null); assert.equal(fixed.last_failed_at,null);
  assert.equal(fixed.source_revision,2);
  for (const kind of ['hash','removed','lease','failed']) {
   await run("UPDATE documents SET status='extracted',sha256='review-bytes',attempts=3,locked_at=NULL,locked_by=NULL WHERE id=$1",[d.id]);
   if (kind==='hash') await run("UPDATE documents SET sha256='different' WHERE id=$1",[d.id]);
   if (kind==='lease') await run("UPDATE documents SET locked_at=now(),locked_by='wf-summarize:active' WHERE id=$1",[d.id]);
   if (kind==='failed') await run("UPDATE documents SET status='failed' WHERE id=$1",[d.id]);
   const before = await get();
   await claim(kind==='removed'? {...env,LLM_FALLBACK_MODELS:''}: env);
   assert.deepEqual(await get(),before,kind);
  }
  assert.deepEqual((await run('SELECT to_jsonb(s) AS value FROM summaries s WHERE subject_id=$1',[d.id])).rows,summaries);

  // Execute the shipped WordPress normalizer and save, including an excluded full window.
  const cursor = {body_id:body,source:'review-cursor',last_seen_at:'2026-09-01T00:00:00Z',last_seen_id:0};
  await run('INSERT INTO source_cursors(body_id,source,last_seen_at) VALUES($1,$2,$3)',[body,cursor.source,cursor.last_seen_at]);
  const normalize = (entries,c) => new Function('$','$input',node('wf-ingest-wp','Normalizar lote').jsCode)(
   ()=>({first:()=>({json:c})}),{all:()=>[{json:{body:entries}}]})[0].json;
  const excluded = Array.from({length:1000},(_,i)=>({id:i+1,mime_type:'application/zip',source_url:'https://source/annex.zip',modified:'2026-09-02T00:00:00Z'}));
  let batch=normalize(excluded,cursor); await workflow('wf-ingest-wp','Guardar documentos y cursor',batch);
  const advanced=(await run('SELECT * FROM source_cursors WHERE body_id=$1 AND source=$2',[body,cursor.source])).rows[0];
  assert.equal(advanced.last_seen_at.toISOString(),'2026-09-02T00:00:00.000Z');
  batch=normalize([{id:1001,mime_type:'application/pdf',source_url:'https://source/valid.pdf',modified:'2026-09-03T00:00:00Z'}],advanced);
  await workflow('wf-ingest-wp','Guardar documentos y cursor',batch);
  assert.equal((await run("SELECT count(*)::int n FROM documents WHERE source='review-cursor'")).rows[0].n,1);

  const feeds=configure({YOUTUBE_CHANNEL_CONGRESO:'review-channel'});
  const payload=(title,source='title',time=null)=>{
   const p=archivedPayload({external_id:'review-video',title,published_at:null,metadata:{channel_id:'review-channel'}},feeds).payload;
   if(source!==undefined) p.metadata.published_at_source=source;
   if(time!==null) p.published_at=time;
   return p;
  };
  const save = async p => (await workflow('wf-ingest-video','Guardar videos y cursor',{
   videos:[p],source:'youtube:review-channel',cursors:[],zero_results:false,
   run:{entries:1,listed_ids:[p.external_id]},run_body_id:null,rejected:[]})).rows[0];
  const video=async ()=>(await run("SELECT * FROM videos WHERE external_id='review-video'")).rows[0];
  let p=payload('Plenaria del Senado 24 de septiembre de 2026');
  assert.equal((await save(p)).inserted,1);
  const v=await video();
  await run("UPDATE videos SET transcript='preserved transcript',status='summarized',metadata=metadata || '{\"internal\":true}',locked_by='wf-summarize:active',locked_at=now() WHERE id=$1",[v.id]);
  await run("INSERT INTO summaries(subject_type,subject_id,input_sha256,model,tl_dr) SELECT 'video',id,transcript_sha256,'fallback','preserved' FROM videos WHERE id=$1",[v.id]);
  p=payload('CONGRESO PLENO - 24 de septiembre de 2026');
  p.source_url='https://www.youtube.com/watch?v=review-video&corrected=1';
  let counts=await save(p); let changed=await video();
  assert.equal(counts.refiled,0); assert.equal(counts.metadata_updated,1); assert.equal(counts.session_relinked,1);
  assert.equal(changed.source_url,p.source_url); assert.equal(changed.title,p.title);
  assert.deepEqual(changed.metadata.joint_body_ids,[senado,body]); assert.equal(changed.metadata.internal,true);
  assert.equal(changed.transcript,'preserved transcript'); assert.equal(changed.status,'summarized'); assert.equal(changed.locked_by,'wf-summarize:active');
  const jointSession=changed.session_id;
  p=payload('Plenaria de la Cámara 25 de septiembre de 2026'); counts=await save(p); changed=await video();
  assert.equal(counts.refiled,1); assert.equal(counts.metadata_updated,0); assert.equal(changed.body_id,body);
  assert.equal(changed.metadata.joint_body_ids,undefined); assert.notEqual(changed.session_id,jointSession);
  assert.equal((await run('SELECT count(*)::int n FROM sessions WHERE id=$1',[jointSession])).rows[0].n,1);
  const snapshot=await video(); counts=await save(p); assert.equal(counts.metadata_updated+counts.refiled+counts.session_relinked,0); assert.deepEqual(await video(),snapshot);
  // Precision upgrades, no downgrades, and legacy dates without provenance stay intact.
  await run("UPDATE videos SET published_at='2026-01-01',metadata=metadata - 'published_at_source' WHERE id=$1",[v.id]);
  await save(p); assert.equal((await video()).published_at.toISOString(),'2026-01-01T00:00:00.000Z'); assert.equal((await video()).metadata.published_at_source,undefined);
  await save({...p,published_at:'2026-09-25T14:00:00Z',metadata:{...p.metadata,published_at_source:'rss'}});
  await save(p); assert.equal((await video()).published_at.toISOString(),'2026-09-25T14:00:00.000Z'); assert.equal((await video()).metadata.published_at_source,'rss');
  await run("UPDATE videos SET published_at='2026-01-01',metadata=jsonb_set(metadata,'{published_at_source}','\"discovered\"') WHERE id=$1",[v.id]);
  const undated=payload('Plenaria de la Cámara','discovered'); undated.published_at=null;
  await save(undated); assert.equal((await video()).published_at.toISOString(),'2026-01-01T00:00:00.000Z'); assert.equal((await video()).session_id,null);
  await save(p); assert.equal((await video()).metadata.published_at_source,'title');
  assert.equal((await video()).published_at.toISOString(),'2026-09-25T17:00:00.000Z');

  // Transcript completion after corrected discovery must keep the newer link.
  const claimed=await video();
  await run("UPDATE videos SET locked_by='wf-ingest-video:regression',locked_at=now() WHERE id=$1",[v.id]);
  const corrected=payload('Plenaria del Senado 26 de septiembre de 2026'); await save(corrected);
  const currentLink=(await video()).session_id;
  await workflow('wf-ingest-video','Guardar transcripción',{...p,text:'preserved transcript',source:'captions'}, {'Reclamar videos pendientes':claimed});
  assert.equal((await video()).session_id,currentLink);
  // Also cover metadata changes before a first transcript existed. Next discovery
  // must link it even though title/body are already correct.
  await run("UPDATE videos SET transcript=NULL,session_id=NULL,locked_by='wf-ingest-video:regression',locked_at=now() WHERE id=$1",[v.id]);
  await workflow('wf-ingest-video','Guardar transcripción',{...p,text:'preserved transcript',source:'captions'}, {'Reclamar videos pendientes':claimed});
  assert.equal((await video()).session_id,null);
  await save(corrected); assert.equal((await video()).session_id,currentLink);
  assert.equal((await run("SELECT tl_dr FROM summaries WHERE subject_type='video' AND subject_id=$1",[v.id])).rows[0].tl_dr,'preserved');

  // Preview/apply the real command within a test savepoint. No external requests exist
  // on this path. A leased record is skipped; unknown channels are reported.
  await run("UPDATE videos SET metadata=metadata || '{\"joint_body_ids\":[]}' WHERE id=$1",[v.id]);
  await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,metadata,locked_at,locked_by) VALUES($1,'youtube','review-leased','CONGRESO PLENO - 24 de septiembre de 2026','https://source','{\"channel_id\":\"review-channel\"}',now(),'wf-ingest-video:active')",[senado]);
  await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,metadata) VALUES($1,'youtube','review-unknown','Plenaria','https://source','{}')",[senado]);
  const client={query: (q,values) => run(q==='BEGIN'?'SAVEPOINT recovery_record':q==='COMMIT'?'RELEASE SAVEPOINT recovery_record':q==='ROLLBACK'?'ROLLBACK TO SAVEPOINT recovery_record':q,values)};
  const before=await video(); const reports=[];
  const preview=await recover(client,{YOUTUBE_CHANNEL_CONGRESO:'review-channel'},false,x=>reports.push(x));
  assert.equal(preview.changed,1); assert.deepEqual(await video(),before);
  const applied=await recover(client,{YOUTUBE_CHANNEL_CONGRESO:'review-channel'},true,()=>{}); assert.equal(applied.changed,1);
  const second=await recover(client,{YOUTUBE_CHANNEL_CONGRESO:'review-channel'},true,()=>{}); assert.equal(second.changed,0);
  assert.equal(second.skipped,2); assert(reports.some(r=>r.reason==='unknown_channel')); assert(reports.some(r=>r.reason==='leased'));
  console.log('review regressions: fallback recovery, WP cursor, video refresh/precision/session races and idempotent offline recovery passed');
 } finally { await run('ROLLBACK'); }
};
