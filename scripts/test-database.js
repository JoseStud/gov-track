// Disposable database only. Exercises the exported SQL, not a rewritten approximation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync,spawn} = require('node:child_process');
const {Client,escapeLiteral} = require('../web/node_modules/pg');
const http = require('node:http');
const root = path.resolve(__dirname,'..');
const container = `cw-regression-${process.pid}`;
const docker = args => execFileSync('docker',args,{encoding:'utf8',maxBuffer:10*1024*1024});
const load = f=>JSON.parse(fs.readFileSync(path.join(root,`n8n/workflows/${f}.json`),'utf8'));
const node = (f,n)=>load(f).nodes.find(x=>x.name===n).parameters;
const literal = x => x == null ? 'NULL' : typeof x==='boolean' ? String(x) : typeof x==='number' ? String(x) : escapeLiteral(x instanceof Date ? x.toISOString() : String(x));
const sql = (query,values)=>query.replace(/\$(\d+)\b/g,(_,i)=>literal(values[Number(i)-1]));
// exec is the n8n execution id: leases are '<workflow>:<execution id>' (CW-47).
const params = (p,json,refs={},env={},prev='Extraer texto en sidecar',exec='regression')=>new Function('$json','$','$env','$prevNode','$execution',`return (${p.options.queryReplacement.slice(3,-2)})`)(json,n=>({item:{json:refs[n]||json}}),env,{name:prev},{id:exec});
const env = {LLM_BASE_URL:'http://mock',LLM_MODEL:'test-model'};
let client, server, tmp, webProcess;
(async()=>{
 docker(['run','-d','--name',container,'-e','POSTGRES_PASSWORD=test','-e','POSTGRES_DB=congreso_watch','-p','127.0.0.1::5432','postgres:16-alpine']);
 const port = Number(docker(['port',container,'5432/tcp']).trim().split(':').at(-1));
 for(let i=0;i<60;i++) {try {client=new Client({host:'127.0.0.1',port,user:'postgres',password:'test',database:'congreso_watch'});await client.connect();break;}catch{await new Promise(r=>setTimeout(r,500));}}
 const run=async(q,v=[])=>client.query(sql(q,v));
 const workflow=async(f,n,json,refs={},e=env,prev,exec)=>{const p=node(f,n);return run(p.query,params(p,json,refs,e,prev,exec));};
 // Both initial application and complete replay, including the web role script.
 const migrations=fs.readdirSync(path.join(root,'db/migrations')).sort();
 for(let replay=0;replay<2;replay++) for(const m of migrations) {
  const content=fs.readFileSync(path.join(root,'db/migrations',m),'utf8');
  if(m.endsWith('.sql')) execFileSync('docker',['exec','-i',container,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','congreso_watch'],{input:content,stdio:['pipe','pipe','pipe']});
  else execFileSync('docker',['exec','-i','-e','POSTGRES_USER=postgres','-e','POSTGRES_DB=congreso_watch','-e','WEB_DB_PASSWORD=testweb',container,'sh','-s'],{input:content,stdio:['pipe','pipe','pipe']});
 }
 await run('CREATE TABLE schema_migrations(version text PRIMARY KEY,applied_at timestamptz DEFAULT now())');
 for(const m of migrations) await run('INSERT INTO schema_migrations(version) VALUES($1)',[m.replace(/\.(sql|sh)$/,'')]);
 console.log('migration application and replay passed');
 const body=(await run("SELECT id FROM bodies WHERE slug='camara'")).rows[0].id;
 const senado=(await run("SELECT id FROM bodies WHERE slug='senado'")).rows[0].id;
 await require('./test-review-recovery')({run,workflow,node,body,senado});
 const insert=async(source='a',b=body)=> (await run("INSERT INTO documents(body_id,source,source_id,source_url,file_url,title,modified_at,metadata) VALUES($1,'test',$2,'https://source','https://file','Agenda','2026-09-01','{\"internal\":true}') RETURNING *",[b,source])).rows[0];
 let doc=await insert();
 const extract=async(d,hash='bytes')=>workflow('wf-extract','Guardar extracción',{id:d.id,source_revision:d.source_revision,sha256:hash,text:'Proyecto de Ley 1 de 2026 primer debate',doc_type:'agenda'}, {},env);
 await run("UPDATE documents SET locked_by='wf-extract:regression',locked_at=now(),attempts=1 WHERE id=$1",[doc.id]);
 await extract(doc);
 // Completeness prevents both reduce and final save; successful checkpoints survive.
 await run("UPDATE documents SET locked_by='wf-summarize:regression',locked_at=now() WHERE id=$1",[doc.id]);
 const base={subject_type:'document',subject_id:doc.id,input_sha256:'bytes',model:'test-model',source_revision:1,chunk_total:2,title:'Agenda',truncated:false,chars_total:15000,chars_covered:15000};
 const checkpoint=async(i,total=2)=>workflow('wf-summarize','Guardar fragmento',{...base,chunk_index:i,chunk_total:total,partial:{tl_dr:'partial'},token_count:1});
 const final={...base,tl_dr:'complete',bullets:[],entities:{},token_count:2,metadata:{truncated:false,chars_total:15000,chars_covered:15000}};
 await checkpoint(1);
 await assert.rejects(()=>workflow('wf-summarize','Reunir fragmentos',base),/Incomplete/);
 await assert.rejects(()=>workflow('wf-summarize','Guardar resumen idempotente',final),/Incomplete/);
 assert.equal((await run('SELECT count(*)::int AS n FROM summaries')).rows[0].n,0);
 assert.equal((await run('SELECT count(*)::int AS n FROM summary_chunks')).rows[0].n,1);
 await checkpoint(2,3);
 await assert.rejects(()=>workflow('wf-summarize','Reunir fragmentos',base),/conflicting/);
 await checkpoint(2);
 await workflow('wf-summarize','Reunir fragmentos',base);
 await workflow('wf-summarize','Guardar resumen idempotente',final);
 assert.equal((await run('SELECT count(*)::int AS n FROM summary_chunks')).rows[0].n,0);
 assert.equal((await run('SELECT status FROM documents WHERE id=$1',[doc.id])).rows[0].status,'summarized');
 // Bill/session evidence, then an older event: latest stage is preserved.
 const derive = json=>new Function('$json',node('wf-bills','Derivar identidad y etapa').jsCode)(json).json;
 const bills=async(d,date,stage='primer debate',sessionDate='2026-09-24')=>{
  await run("UPDATE documents SET locked_by='wf-bills:regression',locked_at=now() WHERE id=$1",[d.id]);
  return workflow('wf-bills','Guardar proyectos y sesión',{...d,doc_type:'agenda',bills:[{numero:'PL-001-2026',titulo:'Por el cual se prueba una ley',stage,event_date:date}],session_date:sessionDate,corporation:'plenaria'});
 };
 await bills(doc,'2026-09-24','segundo debate');
 const old=await insert('old');await bills(old,'2026-09-01');
 assert.equal((await run('SELECT estado FROM bills WHERE body_id=$1',[body])).rows[0].estado,'segundo debate');
 // WordPress changed source invalidates all derived values, preserving internal metadata.
 const ingest={body_id:body,source:'test',documents:[{source_id:'a',source_url:'https://source',file_url:'https://new-file',title:'Revised',modified_at:'2026-09-02',metadata:{wp_id:7}}],last_seen_at:'2026-09-02',last_seen_id:7};
 await workflow('wf-ingest-wp','Guardar documentos y cursor',ingest);
 let revised=(await run('SELECT * FROM documents WHERE id=$1',[doc.id])).rows[0];
 assert.equal(revised.source_revision,2);assert.equal(revised.metadata.internal,true);assert.equal(revised.metadata.wp_id,7);
 assert.equal(revised.sha256,null);assert.equal(revised.locked_by,null);
 assert.equal((await run('SELECT count(*)::int n FROM bill_events WHERE document_id=$1',[doc.id])).rows[0].n,0);
 assert.equal((await run('SELECT estado FROM bills WHERE body_id=$1',[body])).rows[0].estado,'primer debate');
 // This session's agenda currently points to old; assign revised to test clearing it.
 await run('UPDATE sessions SET agenda_document_id=$1',[doc.id]);
 await run("UPDATE documents SET modified_at='2026-09-03' WHERE id=$1",[doc.id]);
 revised=(await run('SELECT * FROM documents WHERE id=$1',[doc.id])).rows[0];
 assert.equal((await run('SELECT agenda_document_id FROM sessions')).rows[0].agenda_document_id,null);
 await run("UPDATE documents SET locked_by='wf-extract:regression',locked_at=now(),attempts=1 WHERE id=$1",[doc.id]);
 await extract(doc,'stale');
 assert.equal((await run('SELECT sha256 FROM documents WHERE id=$1',[doc.id])).rows[0].sha256,null);
 await workflow('wf-extract','Registrar fallo',{error:{message:'stale'}},{'Reclamar documento':doc});
 assert.equal((await run('SELECT error_message FROM documents WHERE id=$1',[doc.id])).rows[0].error_message,null);
 await assert.rejects(()=>workflow('wf-summarize','Guardar fragmento',{...base,chunk_index:1,partial:{},token_count:0}),/Stale/);
 await assert.rejects(()=>workflow('wf-summarize','Guardar resumen idempotente',final),/Stale/);
 await bills(doc,'2026-10-01','stale');
 assert.equal((await run('SELECT estado FROM bills WHERE body_id=$1',[body])).rows[0].estado,'primer debate');
 await workflow('wf-bills','Registrar fallo',{error:{message:'stale bill failure'}},{'Reclamar documento resumido':doc});
 assert.equal((await run('SELECT error_message FROM documents WHERE id=$1',[doc.id])).rows[0].error_message,null);
 await run("UPDATE documents SET locked_by='wf-summarize:regression',locked_at=now() WHERE id=$1",[doc.id]);
 await workflow('wf-summarize','Registrar fallo',{error:{message:'stale summary failure'}},{'Cargar fragmentos previos':base});
 const protectedLease=(await run('SELECT locked_by,error_message FROM documents WHERE id=$1',[doc.id])).rows[0];
 assert.deepEqual(protectedLease,{locked_by:'wf-summarize:regression',error_message:null});
 // Restore extraction lease, re-extract unchanged bytes: existing summary is reused.
 await run("UPDATE documents SET locked_by='wf-extract:regression',locked_at=now() WHERE id=$1",[doc.id]);
 await extract(revised);
 assert.equal((await run('SELECT status FROM documents WHERE id=$1',[doc.id])).rows[0].status,'summarized');
 const revision=revised.source_revision;
 ingest.documents[0].modified_at='2026-09-03';await workflow('wf-ingest-wp','Guardar documentos y cursor',ingest);
 assert.equal((await run('SELECT source_revision FROM documents WHERE id=$1',[doc.id])).rows[0].source_revision,revision);
 await run('DELETE FROM bill_events WHERE document_id=$1',[old.id]);
 // Rebuild only revised evidence, then invalidate with nothing remaining.
 revised=(await run('SELECT * FROM documents WHERE id=$1',[doc.id])).rows[0];await bills(revised,'2026-09-24');
 await run("UPDATE documents SET file_url='https://third-file' WHERE id=$1",[doc.id]);
 assert.equal((await run('SELECT count(*)::int n FROM bills WHERE body_id=$1',[body])).rows[0].n,0);
 console.log('chunk completeness, revision invalidation, stale jobs, summary reuse and bill cleanup passed');
 // CW-45/46: what a wf-extract failure does depends on the node that raised it.
 const failing=await insert('failure-routing');
 const lease=async(attempts=1)=>{await run("DELETE FROM provider_state");await run("UPDATE documents SET locked_by='wf-extract:regression',locked_at=now(),attempts=$2,status='new',error_message=NULL WHERE id=$1",[failing.id,attempts]);};
 const fail=(prev,code,message)=>workflow('wf-extract','Registrar fallo',{error:{httpCode:String(code),message}},{'Reclamar documento':failing},env,prev);
 const failure=async()=>(await run("SELECT attempts,status,locked_by,extract(epoch FROM now()-locked_at)::int/60 AS lease_age_min,provider_cooling_down('llm') AS paused FROM documents WHERE id=$1",[failing.id])).rows[0];
 await lease();await fail('Extraer texto en sidecar',502,'Source returned 503 for https://file');
 assert.deepEqual(await failure(),{attempts:1,status:'new',locked_by:'wf-extract:regression',lease_age_min:0,paused:false});
 await lease();await fail('Extraer texto en sidecar',429,'Extractor is saturated (2/2 ocr jobs)');
 assert.deepEqual(await failure(),{attempts:0,status:'new',locked_by:'wf-extract:regression',lease_age_min:15,paused:false});
 await lease(3);await fail('Extraer texto en sidecar',429,'Extractor is saturated (2/2 ocr jobs)');
 assert.deepEqual(await failure(),{attempts:2,status:'new',locked_by:'wf-extract:regression',lease_age_min:15,paused:false});
 await lease(3);await fail('Extraer texto en sidecar',502,'Source returned 503 for https://file');
 assert.deepEqual(await failure(),{attempts:3,status:'failed',locked_by:null,lease_age_min:null,paused:false});
 await lease();await fail('Clasificar título económico',429,'rate limit');
 assert.deepEqual(await failure(),{attempts:0,status:'new',locked_by:null,lease_age_min:null,paused:true});
 // A deferred row is not claimable until its shortened lease runs out.
 await lease();await fail('Extraer texto en sidecar',429,'Extractor is saturated (2/2 ocr jobs)');
 // Rolled back: the claim takes up to ten rows, and the other fixtures must stay unclaimed.
 const claims=async()=>{await run('BEGIN');try{return (await run(node('wf-extract','Reclamar documento').query,['llm'])).rows.some(r=>r.id===failing.id);}finally{await run('ROLLBACK');}};
 assert.equal(await claims(),false);
 await run("UPDATE documents SET locked_at=now()-interval '21 minutes' WHERE id=$1",[failing.id]);
 assert.equal(await claims(),true);
 await run("DELETE FROM provider_state");await run('DELETE FROM documents WHERE id=$1',[failing.id]);
 console.log('extract failure routing passed');
 // CW-47: a run whose lease was taken over cannot save, fail, checkpoint or write bills on
 // the new holder's lease, and the holder's own writes still land.
 const contested=await insert('contested-lease');
 const leaseOf=async(table,id)=>(await run(`SELECT locked_by FROM ${table} WHERE id=$1`,[id])).rows[0].locked_by;
 await run("UPDATE documents SET locked_by='wf-extract:new-run',locked_at=now(),attempts=2 WHERE id=$1",[contested.id]);
 const extracted={id:contested.id,source_revision:contested.source_revision,sha256:'stale-bytes',text:'texto',doc_type:'agenda'};
 await workflow('wf-extract','Guardar extracción',extracted,{},env,undefined,'old-run');
 await workflow('wf-extract','Registrar fallo',{error:{message:'stale run failed'}},{'Reclamar documento':contested},env,'Extraer texto en sidecar','old-run');
 assert.deepEqual((await run('SELECT locked_by,sha256,status::text,attempts,error_message FROM documents WHERE id=$1',[contested.id])).rows[0],
  {locked_by:'wf-extract:new-run',sha256:null,status:'new',attempts:2,error_message:null});
 await workflow('wf-extract','Guardar extracción',{...extracted,sha256:'holder-bytes'},{},env,undefined,'new-run');
 assert.deepEqual((await run('SELECT locked_by,sha256,status::text FROM documents WHERE id=$1',[contested.id])).rows[0],{locked_by:null,sha256:'holder-bytes',status:'extracted'});
 await run("UPDATE documents SET locked_by='wf-summarize:new-run',locked_at=now() WHERE id=$1",[contested.id]);
 const chunk={subject_type:'document',subject_id:contested.id,input_sha256:'holder-bytes',model:'test-model',source_revision:contested.source_revision,chunk_index:1,chunk_total:1,title:'Agenda',partial:{tl_dr:'p'},token_count:1,truncated:false,chars_total:5,chars_covered:5};
 await assert.rejects(()=>workflow('wf-summarize','Guardar fragmento',chunk,{},env,undefined,'old-run'),/Stale/);
 await workflow('wf-summarize','Guardar fragmento',chunk,{},env,undefined,'new-run');
 await run('DELETE FROM summary_chunks WHERE subject_id=$1',[contested.id]);
 await run("UPDATE documents SET locked_by='wf-bills:new-run',locked_at=now() WHERE id=$1",[contested.id]);
 const billRun=exec=>workflow('wf-bills','Guardar proyectos y sesión',{...contested,doc_type:'agenda',bills:[{numero:'PL-047-2026',titulo:'Por el cual se prueba un lease',stage:'radicado',event_date:'2026-09-30'}],session_date:'2026-09-30',corporation:'plenaria'},{},env,undefined,exec);
 await billRun('old-run');
 assert.equal((await run("SELECT count(*)::int n FROM bills WHERE numero='PL-047-2026'")).rows[0].n,0);
 assert.equal(await leaseOf('documents',contested.id),'wf-bills:new-run');
 await billRun('new-run');
 assert.equal((await run("SELECT count(*)::int n FROM bills WHERE numero='PL-047-2026'")).rows[0].n,1);
 assert.equal(await leaseOf('documents',contested.id),null);
 // Sweeps expire both lease forms for their own workflow, and nothing else.
 const sweep=node('wf-extract','Recuperar leases vencidos').query;
 for(const [lease,age,swept] of [['wf-extract','21 minutes',true],['wf-extract:9','21 minutes',true],['wf-extract:9','1 minute',false],['wf-bills:9','21 minutes',false]]) {
  await run("UPDATE documents SET locked_by=$2,locked_at=now()-$3::interval WHERE id=$1",[contested.id,lease,age]);
  await run(sweep);
  assert.equal(await leaseOf('documents',contested.id),swept?null:lease,`${lease} ${age}`);
 }
 await run('DELETE FROM bill_events WHERE document_id=$1',[contested.id]);await run("DELETE FROM bills WHERE numero='PL-047-2026'");
 await run('DELETE FROM sessions WHERE session_date=$1::date AND agenda_document_id=$2',['2026-09-30',contested.id]);
 await run('DELETE FROM documents WHERE id=$1',[contested.id]);
 console.log('per-run leases: stale save, failure, checkpoint and bills rejected; holder writes land; sweeps by workflow');
 // Videos: multiple recordings share the session, irrespective of arrival order.
 const identity=new Function(fs.readFileSync(path.join(root,'n8n/code/session-identity.js'),'utf8')+'\nreturn sessionIdentity;')();
 const video=async(external,title='Plenaria 24 de septiembre de 2026')=>{
  const v=(await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,locked_by,locked_at) VALUES($1,'youtube',$2,$3,'https://youtube.com/watch?v=mock','wf-ingest-video:regression',now()) RETURNING *",[body,external,title])).rows[0];
  await workflow('wf-ingest-video','Guardar transcripción',{...identity(title),body_id:body,title,text:'presupuesto educación',source:'captions'}, {'Reclamar videos pendientes':v});return v;
 };
 const v1=await video('v1');const v2=await video('v2');const ambiguous=await video('ambiguous','Sesión sin fecha');
 {
  const title='Plenaria 30 de septiembre de 2026';
  const v=(await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,locked_by,locked_at) VALUES($1,'youtube','contested',$2,'https://youtube.com/watch?v=mock','wf-ingest-video:new-run',now()) RETURNING *",[body,title])).rows[0];
  const save=exec=>workflow('wf-ingest-video','Guardar transcripción',{...identity(title),body_id:body,title,text:'transcripcion',source:'captions'},{'Reclamar videos pendientes':v},env,undefined,exec);
  const fail=exec=>workflow('wf-ingest-video','Registrar fallo',{error:{message:'stale'}},{'Reclamar videos pendientes':v},env,undefined,exec);
  const sessions=async()=>(await run("SELECT count(*)::int n FROM sessions WHERE session_date='2026-09-30'")).rows[0].n;
  await save('old-run');await fail('old-run');
  assert.deepEqual((await run('SELECT locked_by,transcript,error_message FROM videos WHERE id=$1',[v.id])).rows[0],{locked_by:'wf-ingest-video:new-run',transcript:null,error_message:null});
  assert.equal(await sessions(),0);
  await save('new-run');
  assert.deepEqual((await run('SELECT locked_by,transcript FROM videos WHERE id=$1',[v.id])).rows[0],{locked_by:null,transcript:'transcripcion'});
  assert.equal(await sessions(),1);
  await run('DELETE FROM videos WHERE id=$1',[v.id]);await run("DELETE FROM sessions WHERE session_date='2026-09-30'");
 }
 // CW-49: an extractor 429 hands the attempt back without opening the YouTube breaker;
 // YouTube's own throttling, relayed by the extractor as 422, still opens it.
 {
  const v=(await run("INSERT INTO videos(body_id,platform,external_id,title,source_url) VALUES($1,'youtube','saturated','Plenaria','https://youtube.com/watch?v=mock') RETURNING *",[body])).rows[0];
  const claimVideo=()=>run("UPDATE videos SET locked_by='wf-ingest-video:regression',locked_at=now(),attempts=2,status='new' WHERE id=$1",[v.id]);
  const failVideo=(code,message)=>workflow('wf-ingest-video','Registrar fallo',{error:{httpCode:code,message}},{'Reclamar videos pendientes':v},env,'Obtener transcripción');
  const state=async()=>(await run("SELECT attempts,status::text,locked_by,provider_cooling_down('youtube') AS paused FROM videos WHERE id=$1",[v.id])).rows[0];
  await run('DELETE FROM provider_state');
  await claimVideo();await failVideo('429','Extractor is saturated (2/2 transcription jobs)');
  assert.deepEqual(await state(),{attempts:1,status:'new',locked_by:null,paused:false});
  await claimVideo();await failVideo('413','Audio is live or longer than 6000 s');
  assert.deepEqual(await state(),{attempts:2,status:'new',locked_by:null,paused:false});
  await claimVideo();await failVideo('422','yt-dlp failed: ERROR: HTTP Error 429: Too Many Requests');
  assert.deepEqual(await state(),{attempts:1,status:'new',locked_by:null,paused:true});
  // A broadcast still on air: refunded, and it opens nothing.
  await run('DELETE FROM provider_state');
  await claimVideo();await failVideo('409','Video is live, scheduled or still processing; retry once it has finished');
  assert.deepEqual(await state(),{attempts:1,status:'new',locked_by:null,paused:false});
  await run('DELETE FROM provider_state');await run('DELETE FROM videos WHERE id=$1',[v.id]);
  console.log('video failure routing: extractor saturation and live broadcasts refunded without the YouTube breaker');
 }
 // Audit 2026-10-02: once a day wf-ingest-wp reaches back behind its cursor and records
 // what it recovers there; and 016 decodes the HTML entities already stored in titles.
 {
  const concejo=(await run("SELECT id FROM bodies WHERE slug='concejo-cartagena'")).rows[0].id;
  const cfg={body_id:concejo,source:'wp-audit',base_url:'https://concejodistritaldecartagena.gov.co'};
  // n8n hands rows on as JSON, so timestamps arrive as ISO strings.
  const read=async(e=env)=>JSON.parse(JSON.stringify([].concat(await workflow('wf-ingest-wp','Leer cursor',cfg,{},e)).at(-1).rows[0]));
  const ago=days=>new Date(Date.now()-days*864e5).toISOString();
  const doc=(id,modified,title='Acta')=>({source_id:id,source_url:'https://source/'+id,file_url:'https://file/'+id,title,published_at:modified,modified_at:modified,metadata:{}});
  const save=async(cursor,documents,last)=>(await workflow('wf-ingest-wp','Guardar documentos y cursor',{body_id:concejo,source:'wp-audit',documents,
    last_seen_at:last??cursor.last_seen_at,last_seen_id:null,reconcile:cursor.reconcile,reconcile_from:cursor.modified_after,previous_last_seen_at:cursor.last_seen_at})).rows[0];
  let cursor=await read();
  assert.equal(cursor.reconcile,true,'a cursor that never reconciled does so on its first run');
  assert.ok(Math.abs(new Date(cursor.modified_after)-new Date(ago(30)))<60e3);
  const twoDays=ago(2);
  assert.deepEqual(await save(cursor,[doc('w1',twoDays)],twoDays),{discovered:1,inserted:1,recovered:0});
  cursor=await read();
  assert.equal(cursor.reconcile,false);
  assert.equal(cursor.modified_after,cursor.last_seen_at,'an ordinary run starts at the cursor');
  // A day later the sweep runs again and finds a PDF the feed had not shown when the
  // cursor passed it.
  await run("UPDATE source_cursors SET metadata=jsonb_set(metadata,'{last_reconciled_at}',to_jsonb(now()-interval '1 day')) WHERE source='wp-audit'");
  cursor=await read();
  assert.equal(cursor.reconcile,true);
  assert.deepEqual(await save(cursor,[doc('w1',twoDays),doc('w0',ago(5))]),{discovered:1,inserted:1,recovered:1});
  const meta=(await run("SELECT metadata FROM source_cursors WHERE source='wp-audit'")).rows[0].metadata;
  assert.equal(meta.last_reconcile.recovered,1);
  assert.equal((await read()).reconcile,false);
  // WP_RECONCILE_DAYS=0 never reconciles.
  await run("UPDATE source_cursors SET metadata='{}' WHERE source='wp-audit'");
  assert.equal((await read({...env,WP_RECONCILE_DAYS:'0'})).reconcile,false);
  // 016: stored titles decoded, search index refreshed, nothing re-extracted.
  const encoded=(await run("INSERT INTO documents(body_id,source,source_id,source_url,file_url,title,sha256) VALUES($1,'wp-media','ent','https://s','https://f','Plenaria &#8211; Orden &#038; anexos  &#8220;Bolívar&#8221;','keep') RETURNING id,source_revision",[concejo])).rows[0];
  const m016=fs.readFileSync(path.join(root,'db/migrations/016_decode_document_titles.sql'),'utf8');
  for(let i=0;i<2;i++) execFileSync('docker',['exec','-i',container,'psql','-v','ON_ERROR_STOP=1','-U','postgres','-d','congreso_watch'],{input:m016,stdio:['pipe','pipe','pipe']});
  const decoded=(await run("SELECT title,sha256,source_revision,search_vector @@ plainto_tsquery('spanish','anexos') AS indexed FROM documents WHERE id=$1",[encoded.id])).rows[0];
  assert.deepEqual(decoded,{title:'Plenaria – Orden & anexos “Bolívar”',sha256:'keep',source_revision:encoded.source_revision,indexed:true});
  await run("DELETE FROM documents WHERE body_id=$1 AND source IN ('wp-audit','wp-media')",[concejo]);await run("DELETE FROM source_cursors WHERE source='wp-audit'");
  console.log('wp reconcile sweep: daily, reaches behind the cursor, counts recoveries; 016 decodes stored titles');
 }
 // Audit 2026-10-02: video discovery from the channel listing. The shipped parser feeds the
 // shipped save: undated entries get their first-seen time, rejections are logged once,
 // and a listing that shares no id with the previous run is reported as a gap.
 {
  const channel='UCX97c2GWfjPKBY5huL1QqcA',source=`youtube:${channel}`;
  const feed=new Function('$env',node('wf-ingest-video','Configurar feeds').jsCode)({YOUTUBE_CHANNEL_CONCEJO_CARTAGENA:channel})[0].json.feeds[0];
  const parse=entries=>new Function('$input','$','$now','$env',node('wf-ingest-video','Interpretar entradas').jsCode)(
    {all:()=>[{json:{channel_id:channel,entries,listing_ok:true,rss_ok:false,errors:{rss:'RSS returned 500'}}}]},()=>({itemMatching:()=>({json:{feed}})}),undefined,{})[0].json;
  const save=async entries=>(await workflow('wf-ingest-video','Guardar videos y cursor',parse(entries))).rows[0];
  const lastRun=async()=>(await run("SELECT status,error_message,metadata FROM ingestion_runs WHERE metadata->>'source'=$1 ORDER BY started_at DESC, id DESC LIMIT 1",[source])).rows[0];
  const entries=[
   {id:'cv-rss',title:'Sesión Plenaria del Concejo Distrital de Cartagena',published_at:new Date(Date.now()-864e5).toISOString()},
   {id:'cv-undated',title:'Sesión Plenaria del Concejo Distrital de Cartagena - Instalación',published_at:null},
   {id:'cv-programme',title:'Podcast desde el Concejo Distrital de Cartagena',published_at:null},
  ];
  assert.deepEqual(await save(entries),{inserted:2,refiled:0,metadata_updated:0,session_relinked:0,zero_results:false});
  const undated=(await run("SELECT published_at > now()-interval '1 minute' AS fresh, metadata->>'published_at_source' AS how FROM videos WHERE external_id='cv-undated'")).rows[0];
  assert.deepEqual(undated,{fresh:true,how:'discovered'});
  let r=await lastRun();
  assert.equal(r.status,'success');assert.equal(r.metadata.rejected_items.length,1);assert.equal(r.metadata.listed_ids,undefined,'ids stay off ingestion_runs');
  assert.equal(r.metadata.rss_ok,false);
  const cursor=(await run('SELECT metadata FROM source_cursors WHERE source=$1',[source])).rows[0].metadata;
  assert.deepEqual(cursor.last_run.listed_ids,['cv-rss','cv-undated','cv-programme']);
  // The next hour lists the same items: nothing new, and the programme is not logged again.
  assert.deepEqual(await save(entries),{inserted:0,refiled:0,metadata_updated:0,session_relinked:0,zero_results:false});
  r=await lastRun();assert.equal(r.status,'success');assert.deepEqual(r.metadata.rejected_items,[]);
  // Everything the listing holds is new: whatever came in between was never seen.
  assert.deepEqual(await save([{id:'cv-later',title:'Sesión Plenaria del Concejo Distrital de Cartagena - Clausura',published_at:null}]),{inserted:1,refiled:0,metadata_updated:0,session_relinked:0,zero_results:false});
  r=await lastRun();assert.equal(r.status,'gap');
  const gap=(await run('SELECT last_error,metadata FROM source_cursors WHERE source=$1',[source])).rows[0];
  assert.match(gap.last_error,/Posible hueco/);assert.equal(gap.metadata.last_gap.previous_listed,3);
  await run("DELETE FROM videos WHERE external_id LIKE 'cv-%'");await run('DELETE FROM source_cursors WHERE source=$1',[source]);
  await run("DELETE FROM ingestion_runs WHERE metadata->>'source'=$1",[source]);
  console.log('video listing: first-seen times, rejections logged once, id-overlap gap check');
  // A joint session goes into the digest of every chamber it names.
  const collector=node('wf-digest','Recopilar actividad diaria');
  const joint=(await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,published_at,metadata) VALUES($1,'youtube','cv-joint','CONGRESO PLENO ELECCIÓN CONTRALOR','https://youtube.com/watch?v=j','2026-09-30 20:00-05',jsonb_build_object('joint_body_ids',jsonb_build_array($1::text,$2::text))) RETURNING id",[senado,body])).rows[0];
  await run('DELETE FROM provider_state');
  const rows=(await run(collector.query.replace(/now\(\)/g,"'2026-10-01 09:00-05'::timestamptz"),params(collector,{},{},env))).rows;
  for(const id of [senado,body]) assert(rows.find(r=>r.body_id===id)?.items.some(i=>i.title==='CONGRESO PLENO ELECCIÓN CONTRALOR'),'joint video in each chamber digest');
  await run('DELETE FROM videos WHERE id=$1',[joint.id]);
 }
 // CW-51: the digest collector, with now() pinned so the result does not depend on when
 // this runs. The window is the 24 hours ending at 06:00 Bogotá on the digest date.
 {
  const concejo=(await run("SELECT id FROM bodies WHERE slug='concejo-cartagena'")).rows[0].id;
  const collector=node('wf-digest','Recopilar actividad diaria');
  const collect=at=>run(collector.query.replace(/now\(\)/g,`'${at}'::timestamptz`),params(collector,{},{},env));
  const digestDoc=async(source,published,fields={})=>{
   const d=await insert(source,concejo);
   await run("UPDATE documents SET published_at=$2::timestamptz,title=$3,status=$4::document_status,sha256=$5,doc_type=$6 WHERE id=$1",
    [d.id,published,source,fields.status||'summarized',fields.sha256??`sha-${source}`,fields.doc_type||'acta']);
   return d;
  };
  const current=await digestDoc('current','2026-09-30 18:00-05');
  await run("INSERT INTO summaries(subject_type,subject_id,input_sha256,model,tl_dr) VALUES('document',$1,'sha-current','test-model','Resumen vigente')",[current.id]);
  const revised=await digestDoc('revised','2026-09-30 07:00-05',{status:'extracted'});
  await run("INSERT INTO summaries(subject_type,subject_id,input_sha256,model,tl_dr) VALUES('document',$1,'sha-of-old-bytes','test-model','Resumen de otro archivo')",[revised.id]);
  await digestDoc('irrelevant','2026-09-30 12:00-05',{doc_type:'irrelevant'});
  await digestDoc('duplicate','2026-09-30 12:00-05',{status:'duplicate',sha256:null});
  await digestDoc('before-window','2026-09-30 05:59-05');
  await digestDoc('after-window','2026-10-01 06:00-05');
  const clip=(await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,transcript,status,published_at) VALUES($1,'youtube','digest-video','Sesion del concejo','https://youtube.com/watch?v=d','transcripcion','summarized','2026-09-30 20:00-05') RETURNING id,transcript_sha256",[concejo])).rows[0];
  await run("INSERT INTO summaries(subject_type,subject_id,input_sha256,model,tl_dr) VALUES('video',$1,$2,'test-model','Resumen del video')",[clip.id,clip.transcript_sha256]);
  await run('DELETE FROM provider_state');
  const row=async at=>(await collect(at)).rows.find(r=>r.body_id===concejo);
  const r=await row('2026-10-01 09:00-05');
  assert.equal(String(r.digest_date.toISOString?r.digest_date.toISOString().slice(0,10):r.digest_date),'2026-10-01');
  assert.deepEqual(r.items.map(i=>[i.title,i.type,i.summary]),[
   ['Sesion del concejo','video','Resumen del video'],['current','acta','Resumen vigente'],['revised','acta',null]]);
  assert.equal(await row('2026-10-01 05:30-05'),undefined,'nothing before 06:00');
  await run("INSERT INTO digests(body_id,digest_date,title,tl_dr,items) VALUES($1,'2026-10-01','t','r','[]')",[concejo]);
  assert.equal(await row('2026-10-01 10:00-05'),undefined,'a body with today\'s digest is not redone');
  await run("DELETE FROM digests WHERE body_id=$1",[concejo]);
  await run("INSERT INTO provider_state(provider,consecutive_failures,cooldown_until) VALUES('llm',1,now()+interval '1 hour')");
  assert.equal(await row('2026-10-01 10:00-05'),undefined,'paused: left for the next hour');
  await run('DELETE FROM provider_state');
  assert.equal((await row('2026-10-01 11:00-05')).items.length,3,'retried once the pause lifts');
  // Retries stop after three failures since 06:00 that were not rate limits, recorded by
  // the workflow's own Registrar fallo; started_at is then pinned like now() above.
  const fail=async(at,error)=>{
   await workflow('wf-digest','Registrar fallo',{error},{'Recopilar actividad diaria':{body_id:concejo}},env,'Validar digest');
   await run("UPDATE ingestion_runs SET started_at=$1::timestamptz WHERE workflow='wf-digest' AND started_at=finished_at",[at]);
   await run('DELETE FROM provider_state');
  };
  const rejected={message:'Digest sin titulo'}, throttled={message:'429 - Too Many Requests',httpCode:'429'};
  for(const at of ['2026-09-30 07:00-05','2026-09-30 08:00-05','2026-09-30 09:00-05']) await fail(at,rejected);
  assert.ok(await row('2026-10-01 07:00-05'),'yesterday\'s failures do not count today');
  await fail('2026-10-01 06:00-05',rejected);await fail('2026-10-01 07:00-05',rejected);
  await fail('2026-10-01 08:00-05',throttled);await fail('2026-10-01 09:00-05',throttled);
  assert.deepEqual((await run("SELECT metadata->>'rate_limited' AS r, count(*)::int AS n FROM ingestion_runs WHERE workflow='wf-digest' AND started_at>='2026-10-01 06:00-05' GROUP BY 1 ORDER BY 1")).rows,
   [{r:'false',n:2},{r:'true',n:2}]);
  assert.ok(await row('2026-10-01 10:00-05'),'two failures and two rate limits: still retried');
  await fail('2026-10-01 10:00-05',rejected);
  assert.equal(await row('2026-10-01 11:00-05'),undefined,'third failure today: no more retries');
  assert.equal(await row('2026-10-01 23:00-05'),undefined,'not later in the day either');
  await run("DELETE FROM ingestion_runs WHERE workflow='wf-digest'");
  await run("DELETE FROM summaries WHERE subject_id IN (SELECT id FROM documents WHERE body_id=$1) OR subject_id=$2",[concejo,clip.id]);
  await run('DELETE FROM videos WHERE id=$1',[clip.id]);await run('DELETE FROM documents WHERE body_id=$1',[concejo]);
  console.log('digest: fixed window, current-file summaries, videos, retried hourly until written or failed three times');
 }
 // 015: free tiers. A per-day quota holds its model until the provider's reset, a retry
 // hint is a floor, and a claim takes the first model in the list whose breaker is closed.
 {
  await run('DELETE FROM provider_state');
  const state=async p=>(await run("SELECT consecutive_failures AS n, round(extract(epoch FROM cooldown_until-now()))::int AS secs, cooldown_until=((date_trunc('day',now() AT TIME ZONE 'America/Los_Angeles')+interval '1 day 5 minutes') AT TIME ZONE 'America/Los_Angeles') AS at_reset FROM provider_state WHERE provider=$1",[p])).rows[0];
  const gemini=JSON.stringify({httpCode:'429',message:"Try spacing your requests out using the batching settings under 'Options'",description:'You exceeded your current quota',
   error:{details:[{violations:[{quotaId:'GenerateRequestsPerDayPerProjectPerModel-FreeTier',quotaValue:'20'}]},{retryDelay:'40s'}]}});
  await run('SELECT provider_rate_limited($1,$2)',['llm:daily',gemini]);
  assert.equal((await state('llm:daily')).at_reset,true,'a per-day quota waits for the reset, not the 40s hint');
  await run('SELECT provider_rate_limited($1,$2)',['llm:hint','{"message":"Please retry in 300.5s."}']);
  assert.ok(Math.abs((await state('llm:hint')).secs-300)<=2,'a retry hint longer than the backoff wins');
  await run('SELECT provider_rate_limited($1,$2)',['llm:busy','{"code":503,"message":"This model is currently experiencing high demand."}']);
  assert.ok(Math.abs((await state('llm:busy')).secs-60)<=2,'no hint: the old one-minute first step');
  await run('SELECT provider_rate_limited($1,$2)',['llm:busy','{"code":503}']);
  assert.ok(Math.abs((await state('llm:busy')).secs-120)<=2,'and it still doubles');

  const pick=async m=>(await run('SELECT llm_pick_model($1) AS m',[m])).rows[0].m;
  await run('DELETE FROM provider_state');
  assert.equal((await run("SELECT llm_breaker('a','a') AS one, llm_breaker('a,b','b') AS many")).rows[0].one,'llm','one model keeps the llm row');
  assert.equal((await run("SELECT llm_breaker('a,b','b') AS k")).rows[0].k,'llm:b');
  assert.equal(await pick('a,b,c'),'a');
  await run("INSERT INTO provider_state(provider,consecutive_failures,cooldown_until) VALUES('llm:a',1,now()+interval '1 hour')");
  assert.equal(await pick('a,b,c'),'b','a paused model falls through to the next');
  await run("INSERT INTO provider_state(provider,consecutive_failures,cooldown_until) VALUES('llm:b',1,now()+interval '1 hour'),('llm:c',1,now()+interval '1 hour')");
  assert.equal(await pick('a,b,c'),null,'every model paused: nothing to claim with');
  assert.equal(await pick('a'),'a','the one-model row is llm, not llm:a');

  // The claim itself, inside a transaction so other subjects stay as they were.
  await run('DELETE FROM provider_state');
  await run("UPDATE documents SET locked_by=NULL,locked_at=NULL WHERE split_part(locked_by,':',1)='wf-summarize'");
  const subjects=[];for(const k of ['claim-1','claim-2']){const d=await insert(k);await run("UPDATE documents SET status='extracted',raw_text='texto',sha256=$2,published_at=now() WHERE id=$1",[d.id,`sha-${k}`]);subjects.push(d.id);}
  const claimNode=node('wf-summarize','Reclamar documento extraído');
  const fallbacks={...env,LLM_FALLBACK_MODELS:'second, third',LLM_CLAIM_LIMIT:'1'};
  const claim=async(e,exec)=>{await run('BEGIN');try{
   const result=await run(claimNode.query,params(claimNode,{},{},e,undefined,exec));
   // The summary repair precedes the claim, so pg returns one result per statement.
   return (Array.isArray(result)?result.at(-1):result).rows.filter(r=>subjects.includes(r.subject_id));
  }finally{await run('ROLLBACK');}};
  assert.deepEqual((await claim(fallbacks,'a')).map(r=>r.model),['test-model'],'LLM_CLAIM_LIMIT=1 takes one subject, with the first model');
  await run("INSERT INTO provider_state(provider,consecutive_failures,cooldown_until) VALUES('llm:test-model',1,now()+interval '1 hour')");
  assert.deepEqual((await claim(fallbacks,'a')).map(r=>r.model),['second'],'primary paused: the claim falls back');
  assert.equal((await claim(env,'a')).length,2,'without fallbacks the llm row is what counts, and the limit defaults to 3');
  await run("INSERT INTO summaries(subject_type,subject_id,input_sha256,model,tl_dr) VALUES('document',$1,'sha-claim-1','third','hecho')",[subjects[0]]);
  assert.deepEqual((await claim({...fallbacks,LLM_CLAIM_LIMIT:'5'},'a')).map(r=>r.subject_id),[subjects[1]],'a summary by any listed model counts as done');
  await run('DELETE FROM summaries WHERE subject_id=$1',[subjects[0]]);
  // One run at a time: a live lease held by another execution blocks the claim, a lease
  // kept only as a failure's retry delay does not.
  await run("UPDATE documents SET locked_by='wf-summarize:other',locked_at=now(),last_failed_at=NULL WHERE id=$1",[subjects[0]]);
  assert.equal((await claim(env,'mine')).length,0,'another run is still working');
  await run("UPDATE documents SET last_failed_at=now() WHERE id=$1",[subjects[0]]);
  assert.equal((await claim(env,'mine')).length,1,'that run failed and left: only its subject waits');

  // Registrar fallo pauses the model that failed, using the whole error body.
  await run('DELETE FROM provider_state');
  await run("UPDATE documents SET locked_by='wf-summarize:regression',locked_at=now(),attempts=1,last_failed_at=NULL WHERE id=$1",[subjects[1]]);
  const loaded={subject_type:'document',subject_id:subjects[1],source_revision:1,input_sha256:'sha-claim-2',model:'second'};
  await workflow('wf-summarize','Registrar fallo',{error:JSON.parse(gemini)},{'Cargar fragmentos previos':loaded},fallbacks);
  assert.equal((await state('llm:second')).at_reset,true,'the fallback model that hit its daily quota waits for the reset');
  assert.equal(await state('llm:test-model'),undefined,'the primary is untouched');
  assert.equal((await run('SELECT attempts FROM documents WHERE id=$1',[subjects[1]])).rows[0].attempts,0,'a quota does not cost the subject an attempt');
  await run('DELETE FROM provider_state');await run(`DELETE FROM documents WHERE id = ANY($1::uuid[])`,[`{${subjects.join(',')}}`]);
  console.log('free tiers: daily quotas wait for the reset, fallback models, claim limit and one run at a time');
 }
 const vids=(await run('SELECT id,session_id FROM videos')).rows;
 assert.equal(vids.find(v=>v.id===v1.id).session_id,vids.find(v=>v.id===v2.id).session_id);
 assert.equal(vids.find(v=>v.id===ambiguous.id).session_id,null);
 assert.equal((await run("SELECT count(*)::int n FROM videos WHERE search_vector @@ websearch_to_tsquery('public.spanish_unaccent','educacion')")).rows[0].n,3);
 const v3=await video('video-first','Plenaria 25 de septiembre de 2026');
 const d2=await insert('video-first');await bills(d2,'2026-09-25','primer debate','2026-09-25');
 assert.equal((await run('SELECT count(*)::int n FROM sessions')).rows[0].n,2);
 assert.equal((await run('SELECT s.agenda_document_id FROM sessions s JOIN videos v ON v.session_id=s.id WHERE v.id=$1',[v3.id])).rows[0].agenda_document_id,d2.id);
 // Equal numbers in different bodies remain distinct UUIDs.
 const other=await insert('other',senado);await bills(other,'2026-09-24');
 assert.equal((await run("SELECT count(DISTINCT id)::int n FROM bills WHERE numero='PL-001-2026'")).rows[0].n,2);
 // Run the actual web data layer against the disposable DB via Node's TS support.
 const dbSource=fs.readFileSync(path.join(root,'web/lib/db.ts'),'utf8').replace('import { Pool, types, type QueryResultRow } from "pg";', 'import pg from '+JSON.stringify(path.join(root,'web/node_modules/pg/lib/index.js'))+'; const {Pool, types} = pg;');
 tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cw-regression-'));const dbPath=path.join(tmp,'db.mts');fs.writeFileSync(dbPath,dbSource);
 process.env.DATABASE_URL=`postgresql://postgres:test@127.0.0.1:${port}/congreso_watch`;
 const db=await import('file://'+dbPath);
 assert.equal(await db.getBill('PL-001-2026'),null);
 assert.equal(await db.getVideo('invalid'),null);
 const billIds=(await run('SELECT id FROM bills')).rows;
 for(const b of billIds) assert.equal((await db.getBill(b.id)).id,b.id);
 assert((await db.searchDocuments('educacion')).some(x=>x.kind==='video'));
 const bodyData=await db.getBody('camara');assert(bodyData.documents.some(x=>x.kind==='video'));
 const session=(await run("SELECT id FROM sessions WHERE body_id=$1 AND session_date='2026-09-24'",[body])).rows[0];
 assert.equal((await db.getSession(session.id)).source_summaries.filter(x=>x.kind==='video').length,2);
 // Duplicate agenda resolves to canonical text/hash/summary.
 const canonical=await insert('canonical');await run("UPDATE documents SET sha256='canonical',status='summarized' WHERE id=$1",[canonical.id]);
 await run("INSERT INTO summaries(subject_type,subject_id,input_sha256,model,tl_dr) VALUES('document',$1,'canonical','test-model','Canonical summary')",[canonical.id]);
 const duplicate=await insert('duplicate');await run("UPDATE documents SET status='duplicate',metadata=jsonb_build_object('duplicate_of',$2::text) WHERE id=$1",[duplicate.id,canonical.id]);
 await run('UPDATE sessions SET agenda_document_id=$1 WHERE id=$2',[duplicate.id,session.id]);
 assert.equal((await db.getSession(session.id)).source_summaries.find(x=>x.kind==='agenda').tl_dr,'Canonical summary');
 for(const n of [0,1,3]) {
  await run('DELETE FROM source_cursors');
  for(let i=0;i<n;i++) await run('INSERT INTO source_cursors(body_id,source) VALUES($1,$2)',[body,`feed-${i}`]);
  const expected=(await run("SELECT count(*)::int n FROM documents WHERE body_id=$1 AND status <> 'duplicate' AND created_at >= now()-interval '24 hours'",[body])).rows[0].n;
  const home=await db.getHomeData();assert.equal(home.available,true);assert.equal(home.sources.find(x=>x.slug==='camara').new_count,expected);
  assert(home.activities.some(x=>x.kind==='video'));assert.equal(home.sources.find(x=>x.slug==='concejo-cartagena').new_count,0);
 }
 // One listing rule for home, body pages and search: text, and not irrelevant.
 {
  const listedRow=async(source,status,docType)=>{
   const d=await insert(source);
   await run("UPDATE documents SET title='Zanahoria '||$2,raw_text='zanahoria',status=$3::document_status,doc_type=$4,sha256=$2 WHERE id=$1",[d.id,source,status,docType]);
   return d;
  };
  const shown=await listedRow('listed-ok','extracted','acta');
  for(const [src,status,type] of [['listed-irrelevant','summarized','irrelevant'],['listed-new','new',null],['listed-failed','failed','acta']]) await listedRow(src,status,type);
  const found=(await db.searchDocuments('zanahoria')).map(x=>x.id);
  assert.deepEqual(found,[shown.id],'search shows only listed rows');
  const onBody=(await db.getBody('camara')).documents.filter(x=>/^Zanahoria/.test(x.title)).map(x=>x.id);
  assert.deepEqual(onBody,[shown.id],'body page shows only listed rows');
  await run("DELETE FROM documents WHERE source_id LIKE 'listed-%'");
 }
 // A joint session is filed under one chamber and listed under each in joint_body_ids.
 {
  const joint=(await run("INSERT INTO videos(body_id,platform,external_id,title,source_url,transcript,status,metadata) VALUES($1,'youtube','joint-pleno','CONGRESO PLENO ELECCIÓN CONTRALOR','https://youtube.com/watch?v=j','t','extracted',jsonb_build_object('attribution','joint','joint_body_ids',jsonb_build_array($1::text,$2::text))) RETURNING id",[senado,body])).rows[0];
  for(const slug of ['senado','camara']) assert((await db.getBody(slug)).documents.some(x=>x.id===joint.id),`joint video on ${slug}`);
  assert(!(await db.getBody('concejo-cartagena')).documents.some(x=>x.id===joint.id));
  await run('DELETE FROM videos WHERE id=$1',[joint.id]);
 }
 // Exercise real HTTP routes from the production build against isolated data.
 if(fs.existsSync(path.join(root,'web/.next/BUILD_ID'))) {
  const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const webPort=probe.address().port;await new Promise(r=>probe.close(r));
  webProcess=spawn(process.execPath,[path.join(root,'web/node_modules/next/dist/bin/next'),'start','-p',String(webPort),'-H','127.0.0.1'],{cwd:path.join(root,'web'),env:{...process.env,DATABASE_URL:process.env.DATABASE_URL},stdio:'pipe'});
  let output='';webProcess.stdout.on('data',c=>output+=c);webProcess.stderr.on('data',c=>output+=c);
  for(let i=0;i<100 && !/Ready in/.test(output);i++) {if(webProcess.exitCode!==null)throw new Error(output);await new Promise(r=>setTimeout(r,100));}
  const page=async route=>fetch(`http://127.0.0.1:${webPort}${route}`);
  assert.equal((await page('/proyecto/PL-001-2026')).status,404);
  assert.equal((await page('/proyecto/00000000-0000-0000-0000-000000000000')).status,404);
  for(const b of billIds) {const response=await page('/proyecto/'+b.id);assert.equal(response.status,200);assert((await response.text()).includes('PL-001-2026'));}
  assert.equal((await page('/video/invalid')).status,404);
  assert.equal((await page('/video/'+v1.id)).status,200);
  const sessionHTML=await (await page('/sesion/'+session.id)).text();
  assert(sessionHTML.includes('Canonical summary'));assert(sessionHTML.includes('Ver video original en YouTube'));
  assert((await (await page('/buscar?q=educacion')).text()).includes(`/video/${v1.id}`));
  webProcess.kill();await new Promise(r=>webProcess.on('exit',r));webProcess=null;
  console.log('production HTTP UUID/video/session/search routes passed');
 }
 await global.congresoPool.end();
 console.log('UUID lookups, mixed feeds, video search, multiple recordings, session sources, duplicate resolution and cursor-independent counts passed');
 if(process.argv.includes('--n8n')) {await isolatedN8n(run,port,body);await isolatedExtract(run,body);}
 // Verify the explicit reset preserves schema, roles, history, bodies and another DB.
 await run('CREATE DATABASE n8n');
 const separate=new Client({host:'127.0.0.1',port,user:'postgres',password:'test',database:'n8n'});await separate.connect();
 await separate.query('CREATE TABLE untouched(value text); INSERT INTO untouched VALUES(\'preserved\')');
 const role=(await run("SELECT oid FROM pg_roles WHERE rolname='congreso_web'")).rows[0].oid;
 await run("UPDATE provider_state SET cooldown_until=now()+interval '1 hour',consecutive_failures=3,last_error='test'");
 await client.query(fs.readFileSync(path.join(root,'scripts/reset-preproduction.sql'),'utf8'));
 for(const table of ['documents','videos','summaries','summary_chunks','bills','bill_events','sessions','digests','source_cursors','ingestion_runs']) assert.equal((await run(`SELECT count(*)::int n FROM ${table}`)).rows[0].n,0);
 assert.equal((await run('SELECT count(*)::int n FROM bodies')).rows[0].n,4);
 assert.equal((await run('SELECT count(*)::int n FROM schema_migrations')).rows[0].n,migrations.length);
 assert.equal((await run("SELECT oid FROM pg_roles WHERE rolname='congreso_web'")).rows[0].oid,role);
 assert.equal((await run('SELECT count(*)::int n FROM provider_state WHERE cooldown_until IS NOT NULL OR consecutive_failures <> 0 OR last_error IS NOT NULL')).rows[0].n,0);
 assert.equal((await separate.query('SELECT value FROM untouched')).rows[0].value,'preserved');await separate.end();
 console.log('explicit reset preserved bodies, roles, schema, migration history and separate n8n database');

})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(webProcess)webProcess.kill();if(server)await new Promise(r=>server.close(r));if(client)await client.end();try{docker(['rm','-f',container]);}catch{}if(tmp)fs.rmSync(tmp,{recursive:true,force:true});});

async function isolatedN8n(run,port,body) {
 let calls=0; let failSecondChunk=false; const seen=[];
 server=http.createServer((req,res)=>{let data='';req.on('data',c=>data+=c);req.on('end',()=>{
  calls++;const request=JSON.parse(data);seen.push({at:Date.now(),model:request.model}); const fail = failSecondChunk && request.messages.some(m=>/Fragmento 2\/2/.test(m.content));
  res.setHeader('Content-Type','application/json');if(fail){res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'broken JSON'}}]}));return;}
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({tl_dr:'Mock complete summary',temas:['Tema'],decisiones:[],votaciones:[],proyectos_mencionados:[],citaciones:[],personas:[]})}}],usage:{prompt_tokens:1,completion_tokens:1}}));
 });});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const mockPort=server.address().port;
 const d=(await run("INSERT INTO documents(body_id,source,source_id,source_url,file_url,title,raw_text,sha256,status) VALUES($1,'n8n','test','https://source','https://file','Acta',repeat('x',13000),'n8n-hash','extracted') RETURNING id",[body])).rows[0];
 // Only the supplied workflow runs. No external feeds, models, or credentials.
 const wf=load('wf-summarize');wf.id='cw-isolated-summary';wf.name='Congreso isolated regression';wf.active=false;
 const trigger=wf.nodes.find(n=>n.type==='n8n-nodes-base.scheduleTrigger');trigger.type='n8n-nodes-base.manualTrigger';trigger.typeVersion=1;trigger.parameters={};
 for(const n of wf.nodes) if(n.type==='n8n-nodes-base.postgres') n.credentials={postgres:{id:'cw-test-pg',name:'Disposable Postgres'}};
 // Limit claims to our integration subject, leaving all other regression rows untouched.
 wf.nodes.find(n=>n.name==='Reclamar video transcrito').parameters.query=wf.nodes.find(n=>n.name==='Reclamar video transcrito').parameters.query.replace("WHERE v.status = 'extracted'","WHERE false AND v.status = 'extracted'");
 const claim=wf.nodes.find(n=>n.name==='Reclamar documento extraído');claim.parameters.query=claim.parameters.query.replace("WHERE d.status = 'extracted'",`WHERE d.id = '${d.id}'::uuid AND d.status = 'extracted'`);
 fs.writeFileSync(path.join(tmp,'workflow.json'),JSON.stringify(wf));
 fs.writeFileSync(path.join(tmp,'credentials.json'),JSON.stringify([{id:'cw-test-pg',name:'Disposable Postgres',type:'postgres',data:{host:'127.0.0.1',port,database:'congreso_watch',user:'postgres',password:'test',ssl:'disable'}}]));
 const base=['run','--rm','--network','host','--user',`${process.getuid()}:${process.getgid()}`,'-v',`${tmp}:/work`,'-e','N8N_USER_FOLDER=/work','-e','N8N_ENCRYPTION_KEY=isolated-regression-encryption-key','-e','N8N_DIAGNOSTICS_ENABLED=false','-e','N8N_BLOCK_ENV_ACCESS_IN_NODE=false','-e','N8N_RUNNERS_ENABLED=false','-e',`LLM_BASE_URL=http://127.0.0.1:${mockPort}`,'-e','LLM_MODEL=test-model','-e','LLM_FALLBACK_MODELS=fallback-model','-e','LLM_REQUEST_INTERVAL_MS=1500','n8nio/n8n:2.38.7'];
 const command=async args=>new Promise((resolve,reject)=>{const child=spawn('docker',[...base,...args]);let log='';child.stdout.on('data',c=>log+=c);child.stderr.on('data',c=>log+=c);child.on('exit',code=>{fs.writeFileSync(path.join(tmp,`${args[0].replace(':','-')}.log`),log);if(code)reject(new Error(log.slice(-5000)));else resolve(log);});});
 await command(['import:credentials','--input=/work/credentials.json']);
 await command(['import:workflow','--input=/work/workflow.json']);
 const output=await command(['execute','--id=cw-isolated-summary','--rawOutput']);
 assert.equal((await run('SELECT status FROM documents WHERE id=$1',[d.id])).rows[0].status,'summarized',output.slice(-4000));
 assert.equal((await run('SELECT tl_dr FROM summaries WHERE subject_id=$1',[d.id])).rows[0].tl_dr,'Mock complete summary');
 assert.equal(calls,3,'two chunks plus consolidation');
 assert.ok(seen[1].at-seen[0].at>=1400,`LLM_REQUEST_INTERVAL_MS spaces the two chunk calls (${seen[1].at-seen[0].at} ms)`);
 assert.equal((await run('SELECT count(*)::int n FROM summary_chunks WHERE subject_id=$1',[d.id])).rows[0].n,0);
 // Fail chunk two: the successful checkpoint remains, and reduce is never called.
 await run('DELETE FROM summaries WHERE subject_id=$1',[d.id]);
 await run("UPDATE documents SET status='extracted',locked_at=NULL,locked_by=NULL WHERE id=$1",[d.id]);
 failSecondChunk=true;calls=0;
 await command(['execute','--id=cw-isolated-summary','--rawOutput']);
 assert.equal(calls,2,'incomplete work must never call consolidation');
 assert.equal((await run('SELECT count(*)::int n FROM summaries WHERE subject_id=$1',[d.id])).rows[0].n,0);
 assert.equal((await run('SELECT count(*)::int n FROM summary_chunks WHERE subject_id=$1',[d.id])).rows[0].n,1);
 assert.equal((await run('SELECT status FROM documents WHERE id=$1',[d.id])).rows[0].status,'extracted');
 // Retry maps only the missing checkpoint, then reduces the complete pair.
 await run('UPDATE documents SET locked_at=NULL,locked_by=NULL WHERE id=$1',[d.id]);
 failSecondChunk=false;calls=0;
 await command(['execute','--id=cw-isolated-summary','--rawOutput']);
 assert.equal(calls,2,'one missing map plus consolidation');
 assert.equal((await run('SELECT status FROM documents WHERE id=$1',[d.id])).rows[0].status,'summarized');
 // A fully checkpointed resume skips both map calls.
 await run('DELETE FROM summaries WHERE subject_id=$1',[d.id]);
 await run("UPDATE documents SET status='extracted',locked_at=NULL,locked_by=NULL WHERE id=$1",[d.id]);
 for(const i of [1,2]) await run("INSERT INTO summary_chunks(subject_type,subject_id,input_sha256,model,chunk_index,chunk_total,partial) VALUES('document',$1,'n8n-hash','test-model',$2,2,'{\"tl_dr\":\"resumed\"}')",[d.id,i]);
 calls=0;await command(['execute','--id=cw-isolated-summary','--rawOutput']);
 assert.equal(calls,1,'full resume only consolidates');
 assert.equal((await run('SELECT status FROM documents WHERE id=$1',[d.id])).rows[0].status,'summarized');
 // The primary model paused: the whole run, and the summary's attribution, use the fallback.
 await run('DELETE FROM summaries WHERE subject_id=$1',[d.id]);
 await run("UPDATE documents SET status='extracted',locked_at=NULL,locked_by=NULL WHERE id=$1",[d.id]);
 await run("INSERT INTO provider_state(provider,consecutive_failures,cooldown_until) VALUES('llm:test-model',1,now()+interval '1 hour') ON CONFLICT (provider) DO UPDATE SET cooldown_until=EXCLUDED.cooldown_until");
 seen.length=0;await command(['execute','--id=cw-isolated-summary','--rawOutput']);
 assert.deepEqual([...new Set(seen.map(c=>c.model))],['fallback-model'],'every call of the run goes to the fallback');
 assert.equal((await run('SELECT model FROM summaries WHERE subject_id=$1',[d.id])).rows[0].model,'fallback-model');
 await run('DELETE FROM provider_state');
 console.log('isolated n8n: complete, missing-chunk rejection, partial retry, full resume, request spacing and fallback model passed with mocked provider');
}

// CW-45/46/48 inside the real n8n: three claimed documents fail in three different ways in
// one execution, and only the classifier's 429 may open the LLM pause. The mock plays the
// extractor (answering per requested file_url, as the real one would after its own
// download) and the LLM. It also records every path asked of it, which is how this checks
// that n8n never fetched a document itself.
async function isolatedExtract(run,body) {
 await new Promise(r=>server.close(r));
 const hits={};
 server=http.createServer((req,res)=>{let data='';req.on('data',c=>data+=c);req.on('end',()=>{
  hits[req.url]=(hits[req.url]||0)+1;
  res.setHeader('Content-Type','application/json');
  if(req.url==='/pdf-text'){
   const file=new URL(JSON.parse(data).url).pathname;hits[`pdf-text ${file}`]=(hits[`pdf-text ${file}`]||0)+1;
   if(req.headers['x-api-key']!=='isolated'){res.statusCode=401;res.end('{}');return;}
   if(file==='/gone.pdf'){res.statusCode=502;res.end(JSON.stringify({detail:'Source returned 503 for https://www.camara.gov.co/gone.pdf'}));return;}
   if(file==='/scanned.pdf'){res.statusCode=429;res.setHeader('Retry-After','60');res.end(JSON.stringify({detail:'Extractor is saturated (2/2 ocr jobs)'}));return;}
   if(file==='/complete.pdf'){res.end(JSON.stringify({text:'Acta de la sesion plenaria. '.repeat(30),sha256:'c'.repeat(64),ocr_used:true,page_count:4,bytes_downloaded:4321}));return;}
   if(file==='/text.pdf'){res.end(JSON.stringify({text:'El texto de esta convocatoria es suficientemente largo para no requerir OCR. '.repeat(12),sha256:'a'.repeat(64),ocr_used:false,page_count:1,bytes_downloaded:1234}));return;}
  }
  if(req.url==='/chat/completions'){res.statusCode=429;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:{message:'Rate limit reached'}}));return;}
  res.statusCode=404;res.end();
 });});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const mock=`http://127.0.0.1:${server.address().port}`;
 await run('DELETE FROM provider_state');
 const doc=async(id,title,file)=>(await run("INSERT INTO documents(body_id,source,source_id,source_url,file_url,title) VALUES($1,'n8n-extract',$2,'https://source',$3,$4) RETURNING id,source_revision",[body,id,mock+file,title])).rows[0];
 const gone=await doc('gone','Acta 1 de 2026','/gone.pdf');
 const scanned=await doc('scanned','Acta 2 de 2026','/scanned.pdf');
 const unknown=await doc('unknown','Convocatoria a rueda de prensa','/text.pdf');
 const complete=await doc('complete','Acta 3 de 2026','/complete.pdf');
 const ids=[gone,scanned,unknown,complete].map(d=>`'${d.id}'::uuid`).join(',');
 const wf=load('wf-extract');wf.id='cw-isolated-extract';wf.name='Congreso isolated extract regression';wf.active=false;
 const trigger=wf.nodes.find(n=>n.type==='n8n-nodes-base.scheduleTrigger');trigger.type='n8n-nodes-base.manualTrigger';trigger.typeVersion=1;trigger.parameters={};
 for(const n of wf.nodes) if(n.type==='n8n-nodes-base.postgres') n.credentials={postgres:{id:'cw-test-pg',name:'Disposable Postgres'}};
 const claim=wf.nodes.find(n=>n.name==='Reclamar documento');
 assert(claim.parameters.query.includes("WHERE status = 'new'"));
 claim.parameters.query=claim.parameters.query.replace("WHERE status = 'new'",`WHERE id IN (${ids}) AND status = 'new'`);
 fs.writeFileSync(path.join(tmp,'extract.json'),JSON.stringify(wf));
 const base=['run','--rm','--network','host','--user',`${process.getuid()}:${process.getgid()}`,'-v',`${tmp}:/work`,'-e','N8N_USER_FOLDER=/work','-e','N8N_ENCRYPTION_KEY=isolated-regression-encryption-key','-e','N8N_DIAGNOSTICS_ENABLED=false','-e','N8N_BLOCK_ENV_ACCESS_IN_NODE=false','-e','N8N_RUNNERS_ENABLED=false',
  '-e',`LLM_BASE_URL=${mock}`,'-e','LLM_MODEL=test-model','-e',`EXTRACTOR_URL=${mock}`,'-e','EXTRACTOR_API_KEY=isolated','-e','APP_USER_AGENT=CongresoWatch/test','n8nio/n8n:2.38.7'];
 const command=async args=>new Promise((resolve,reject)=>{const child=spawn('docker',[...base,...args]);let log='';child.stdout.on('data',c=>log+=c);child.stderr.on('data',c=>log+=c);child.on('exit',code=>{fs.writeFileSync(path.join(tmp,`extract-${args[0].replace(':','-')}.log`),log);if(code)reject(new Error(log.slice(-5000)));else resolve(log);});});
 await command(['import:workflow','--input=/work/extract.json']);
 let output='';try{output=await command(['execute','--id=cw-isolated-extract','--rawOutput']);}catch(e){output=e.message;}
 const row=async d=>(await run("SELECT attempts,status::text,locked_by,round(extract(epoch FROM now()-locked_at)/60)::int AS lease_age_min,error_message FROM documents WHERE id=$1",[d.id])).rows[0];
 const context=JSON.stringify({hits,gone:await row(gone),scanned:await row(scanned),unknown:await row(unknown),output:output.slice(-3000)});
 // Every path was actually exercised, so each outcome below is the real node's doing.
 assert(hits['pdf-text /gone.pdf']>=1&&hits['pdf-text /scanned.pdf']>=1&&hits['pdf-text /text.pdf']>=1&&hits['/chat/completions']>=1,context);
 assert.deepEqual(Object.keys(hits).filter(k=>k.endsWith('.pdf')&&!k.startsWith('pdf-text ')),[],'n8n fetched a document itself: '+context);
 const {error_message:goneError,...goneState}=await row(gone);
 assert.match(goneState.locked_by,/^wf-extract:\d+$/,context);delete goneState.locked_by;
 assert.deepEqual(goneState,{attempts:1,status:'new',lease_age_min:0},context);
 assert.match(goneError||'',/503/,context);
 const {error_message:_s,...scannedState}=await row(scanned);
 assert.equal(scannedState.locked_by,(await row(gone)).locked_by,'one execution, one lease token');delete scannedState.locked_by;
 assert.deepEqual(scannedState,{attempts:0,status:'new',lease_age_min:15},context);
 const {error_message:_u,...unknownState}=await row(unknown);
 assert.deepEqual(unknownState,{attempts:0,status:'new',locked_by:null,lease_age_min:null},context);
 assert.equal((await run("SELECT provider_cooling_down('llm') AS p")).rows[0].p,true,context);
 // The success path stores what the extractor reported, with no n8n-side download or hash.
 assert.deepEqual((await run('SELECT status::text,sha256,ocr_used,page_count,doc_type,locked_by,attempts,length(raw_text)>0 AS has_text FROM documents WHERE id=$1',[complete.id])).rows[0],
  {status:'extracted',sha256:'c'.repeat(64),ocr_used:true,page_count:4,doc_type:'acta',locked_by:null,attempts:0,has_text:true},context);
 await run('DELETE FROM provider_state');await run(`DELETE FROM documents WHERE id IN (${ids})`);
 console.log('isolated n8n extract: only the extractor fetched documents; source 503 charged, OCR saturation deferred, only the classifier 429 paused the LLM');
}
