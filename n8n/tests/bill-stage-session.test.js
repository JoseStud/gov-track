const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname,'../..');
const read = p => fs.readFileSync(path.join(root,p),'utf8');
const wf = JSON.parse(read('n8n/workflows/wf-bills.json'));
const code = wf.nodes.find(n => n.name === 'Derivar identidad y etapa').parameters.jsCode;
const derive = json => new Function('$json', code)({title:'Agenda',doc_type:'agenda',...json}).json;
let result = derive({raw_text:'I. PRIMER DEBATE\nProyecto de Ley 1 de 2026\n\nII. SEGUNDO DEBATE\nProyecto de Ley 2 de 2026'});
assert.deepEqual(result.bills.map(b=>b.stage), ['programado para primer debate','programado para segundo debate']);
result = derive({raw_text:'III. Discusión y votación de proyectos de ley en primer debate\nProyecto de Ley 1 de 2026\n\nIV. Discusión y votación de proyectos de ley en segundo debate\nProyecto de Ley 2 de 2026'});
assert.deepEqual(result.bills.map(b=>b.stage), ['programado para primer debate','programado para segundo debate']);
result = derive({doc_type:'acta',raw_text:'Hace años hubo un segundo debate.\n\nProyecto de Ley 3 de 2026'});
assert.equal(result.bills[0].stage,'documento publicado');
result = derive({doc_type:'acta',raw_text:'Proyecto de Ley 3 de 2026 primer debate y segundo debate'});
assert.equal(result.bills[0].stage,'documento publicado');
result = derive({title:'Ponencia primer debate',doc_type:'ponencia',raw_text:'Proyecto de Ley 1 de 2026\n\nProyecto de Ley 2 de 2026'});
assert.deepEqual(result.bills.map(b=>b.stage), ['documento publicado','documento publicado']);
result = derive({title:'Ponencia primer debate Proyecto de Ley 1 de 2026',doc_type:'ponencia'});
assert.equal(result.bills[0].stage,'ponencia para primer debate');
const identityCode = read('n8n/code/session-identity.js');
const identity = new Function(identityCode+'\nreturn sessionIdentity;')();
for(const title of ['COMISIÓN SÉPTIMA SENADO - 24 de Septiembre de 2026','Comisión VII - 24/09/2026','Comisión 7 - Septiembre 24 de 2026']) {
 assert.deepEqual(identity(title),{session_date:'2026-09-24',corporation:'comisión 7'});
}
assert.equal(identity('Plenaria 31 de febrero de 2026').session_date,null);
assert.equal(identity('Sesión 24 de septiembre de 2026').session_date,null);
assert.equal(identity('Plenaria sin fecha').session_date,null);
assert.equal(identity('Plenaria 24/09/2026 y 25/09/2026').session_date,null);
assert.equal(identity('Plenaria y comisión primera 24/09/2026').session_date,null);
for(const file of ['wf-bills','wf-ingest-video']) {
 const nodes=JSON.parse(read(`n8n/workflows/${file}.json`)).nodes;
 assert(nodes.some(n=>n.parameters.jsCode?.includes(identityCode)));
}
console.log('bill stages and explicit session identities passed');
