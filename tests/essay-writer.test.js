import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeWrittenEssay, essayWriterMessages } from '../server/essay-writer.js'

const knowledge = {status:'available',sources:[{id:'K1',text:'Use specific examples to support the main argument.'}]}
const valid = {name:'举例论证',sourceId:'K1',quote:'Use specific examples',application:'For example, books broaden our horizons.',explanation:'通过阅读的具体益处支持观点。'}
const raw = {title:'Reading',essay:'For example, books broaden our horizons.',outline:['提出阅读的好处'],techniques:[valid]}
test('only verifiable quotations and essay applications are displayed', () => {
  const result=normalizeWrittenEssay({...raw,techniques:[valid,{...valid,sourceId:'K9'},{...valid,quote:'Invented quotation'},{...valid,application:'Invented application'},{...valid,quote:''}]},'Reading',knowledge)
  assert.deepEqual(result.techniques,[valid])
  assert.equal(result.wordCount,6)
  for (const status of ['unconfigured','empty','unavailable']) {
    const fallback=normalizeWrittenEssay(raw,'Reading',{status,sources:[]})
    assert.equal(fallback.techniques.length,0)
    assert.ok(fallback.notice.includes('普通 AI'))
    assert.equal(fallback.essay,raw.essay)
  }
  assert.ok(normalizeWrittenEssay({...raw,techniques:[]},'Reading',knowledge).notice.includes('未获得可核验'))
  assert.deepEqual(JSON.parse(essayWriterMessages('Reading',knowledge)[1].content).knowledgeSources,knowledge.sources)
})
test('generation endpoint validates input, persists sources, falls back and isolates records', async () => {
  Object.assign(process.env,{VERCEL:'1',DEEPSEEK_API_KEY:'fake',DEEPSEEK_BASE_URL:'http://deepseek',ANYTHINGLLM_URL:'http://knowledge',ANYTHINGLLM_API_KEY:'fake',ANYTHINGLLM_WORKSPACE_SLUG:'cet6',AI_RATE_LIMIT:'100',DATABASE_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'essay-writer-test-'))})
  const {requestHandler}=await import('../server/index.js')
  const server=http.createServer(requestHandler)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  const realFetch=globalThis.fetch
  let retrievalMode='available', modelRaw=raw, retrievals=0, generations=0
  globalThis.fetch=async (url,options)=>{
    if(String(url).startsWith('http://knowledge')) {
      retrievals++
      assert.equal(JSON.parse(options.body).query,'Reading')
      if(retrievalMode==='unavailable') return new Response('',{status:503})
      return Response.json({results:retrievalMode==='empty' ? [] : [{text:knowledge.sources[0].text}]})
    }
    generations++
    assert.equal(url,'http://deepseek/chat/completions')
    assert.deepEqual(JSON.parse(options.body).response_format,{type:'json_object'})
    return Response.json({choices:[{message:{content:JSON.stringify(modelRaw)}}]})
  }
  const call=async (route,body,owner='writer-test')=>{
    const response=await realFetch(`http://127.0.0.1:${server.address().port}${route}`,{method:body ? 'POST' : 'GET',headers:{'Content-Type':'application/json','X-User-Id':owner},...(body ? {body:JSON.stringify(body)} : {})})
    return {status:response.status,data:await response.json()}
  }
  try {
    for(const prompt of ['', 'x'.repeat(3001)]) assert.equal((await call('/api/essay/generate',{prompt})).status,400)
    assert.equal(retrievals,0); assert.equal(generations,0)
    modelRaw={text:'Write 150–200 words. Begin with "Independent learning matters."'}
    const ocr=await call('/api/ocr',{imageData:'data:image/jpeg;base64,dGVzdA==',type:'essay',purpose:'prompt'})
    assert.equal(ocr.status,200)
    assert.equal(ocr.data.text,modelRaw.text)
    assert.equal(retrievals,0)
    assert.equal((await call('/api/records')).data.total,0)
    modelRaw=raw
    const first=await call('/api/essay/generate',{prompt:'Reading'})
    assert.equal(first.status,200)
    assert.deepEqual(first.data.result.techniques,[valid])
    assert.deepEqual(first.data.result.sources,knowledge.sources)
    assert.deepEqual(first.data.record.result,first.data.result)
    assert.equal(first.data.record.mode,'generate')
    assert.equal(first.data.record.originalText,'Reading')
    const again=await call('/api/essay/generate',{prompt:'Reading',recordId:first.data.record.id})
    assert.equal(again.data.record.id,first.data.record.id)
    assert.equal((await call(`/api/records/${first.data.record.id}`,null,'someone-else')).status,404)
    for(const status of ['empty','unavailable','unconfigured']) {
      retrievalMode=status
      if(status==='unconfigured') process.env.ANYTHINGLLM_API_KEY=''
      const fallback=await call('/api/essay/generate',{prompt:'Reading'})
      assert.equal(fallback.status,200)
      assert.equal(fallback.data.result.knowledgeStatus,status)
      assert.deepEqual(fallback.data.result.techniques,[])
      assert.deepEqual(fallback.data.result.sources,[])
      assert.ok(fallback.data.result.notice)
    }
    modelRaw={score:12,items:[{original:'Books are useful.',corrected:'Books are useful.'}]}
    await call('/api/grade',{type:'essay',mode:'basic',text:'Books are useful.'})
    const records=await call('/api/records')
    assert.equal(records.data.stats.average,12)
    modelRaw={title:'Missing essay'}
    assert.equal((await call('/api/essay/generate',{prompt:'Reading'})).status,502)
    assert.equal((await call('/api/records')).data.total,records.data.total)
  } finally {
    globalThis.fetch=realFetch
    await new Promise(resolve=>server.close(resolve))
  }
})

