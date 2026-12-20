'use strict';
// Explicit opt-in. Exercise the real importer, SQLite and report serializer in
// a disposable process. No driver, model, DSH process or file-backed database.
const {Readable}=require('node:stream');
const {createGzip}=require('node:zlib');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {service}=require('../src/api.cjs');
const {describe}=require('../src/drivers.cjs');
const {options,select}=require('../src/suite.cjs');
const {supported}=require('../src/dsh.cjs');
const {sampling}=require('../src/trials.cjs');
const {create}=require('../src/reports.cjs');

async function main(gzip) {
  const models=Array.from({length:32},(_,i)=>describe({name:'mock-'+i,engine:'mock'}));
  const job=create(options({mode:'harness',profile:'4070-laptop',timeout:600}),
    {gpu:'RTX 4070 Laptop GPU',hardware:{}},models);
  Object.assign(job,{source:'external',status:'completed',dshVersion:supported});
  const tasks=select(job);
  assert.equal(tasks.length,216);
  const samples=Array.from({length:600},(_,i)=>[i*1000+0.123456789,113.125,72]);
  let bytes=0,wire=0;
  function* chunks() {
    yield '{"job":'+JSON.stringify(job)+',"answers":[';
    let first=true;
    for(const m of models) {
      const session=randomUUID();
      for(const [i,q] of tasks.entries()) {
        const turns=q.turns?.length||1;
        const a={model:m.id,question:q.id,output:'{}',finishReason:'stop',tokens:20,inputTokens:50,
          status:'ok',trial:q.trial,seed:sampling(q.trial).seed,
          harness:{events:[],turns,...(q.turns&&{responses:Array(turns).fill('{}')})},
          telemetry:{session,startMs:i*600000,durationMs:600000,powerSource:'draw',samples}};
        yield (first?'':',')+JSON.stringify(a);
        first=false;
      }
    }
    yield ']}';
  }
  function* measured() {
    for(const chunk of chunks()) {
      const data=Buffer.from(chunk);
      bytes+=data.length;
      yield data;
    }
  }
  const origin='http://127.0.0.1:9999';
  const app=service({},':memory:');
  const input=Readable.from(measured());
  const req=gzip?input.pipe(createGzip({level:1})):input;
  req.on('data',chunk=>{wire+=chunk.length;});
  req.headers={origin,'content-type':gzip?'application/gzip':'application/json'};
  req.method='POST';
  const res={writeHead(status){this.status=status;},end(body){this.data=JSON.parse(body);}};
  await app.handle(req,res,'/api/bench/import'+(gzip?'-gzip':''),origin);
  assert.equal(res.status,200,res.data?.error?.message);
  assert(bytes>96*1024*1024);
  assert(gzip?wire<96*1024*1024:wire===bytes);
  const slice={writeHead(code){this.status=code;},end(body){
    const {job,answers}=JSON.parse(body);
    assert.equal(job.total,216);
    assert.equal(job.rows.length,1);
    assert.equal(answers.length,216);
    assert(answers.every(a=>a.model===models[7].id && a.telemetry.samples.length===600));
  }};
  await app.handle({method:'GET'},slice,'/api/bench/report-model/'+res.data.id+'/'+models[7].id,origin);
  assert.equal(slice.status,200);
  const out={writeHead(code){this.status=code;},end(body){
    const {job,answers}=JSON.parse(body);
    assert.equal(job.status,'completed');
    assert.equal(job.done,6912);
    assert.equal(answers.length,job.total);
    assert.equal(job.rows.length,32);
    assert(job.rows.every(r=>r.metrics.powerSamples===216*600 && r.metrics.energyTokens===216*20));
    assert(answers.every(a=>a.telemetry.samples.length===600));
    assert.deepEqual(answers.at(-1).telemetry.samples,samples);
  }};
  await app.handle({method:'GET'},out,'/api/bench/report/'+res.data.id,origin);
  assert.equal(out.status,200);
  await app.shutdown();
  console.log({gzip,bytes,wire,answers:job.total,samples:job.total*600,single:216});
}
main(process.argv.includes('--gzip')).catch(e=>{console.error(e.message);process.exitCode=1;});
