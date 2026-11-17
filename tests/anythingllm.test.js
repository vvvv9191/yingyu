import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { searchEssayKnowledge } from '../server/anythingllm.js'

const env = { ANYTHINGLLM_URL: 'http://knowledge/', ANYTHINGLLM_API_KEY: 'test-secret', ANYTHINGLLM_WORKSPACE: 'cet 6' }
test('retrieval contract, deduplication and context limits', async () => {
  const result = await searchEssayKnowledge('essay', { env, fetchImpl: async (url, options) => {
    assert.equal(url, 'http://knowledge/api/v1/workspace/cet%206/vector-search')
    assert.equal(options.headers.Authorization, 'Bearer test-secret')
    assert.deepEqual(JSON.parse(options.body), { query: 'essay', topN: 4, scoreThreshold: 0.25 })
    return Response.json({ results: [{text:'use transitions'}, {text:'use transitions'}, {text:'x'.repeat(5000)}, {}] })
  } })
  assert.equal(result.match(/use transitions/g).length, 1)
  assert.ok(result.length < 2100)
})
test('missing config, HTTP failure, invalid JSON, empty results and timeout fall back', async () => {
  assert.equal(await searchEssayKnowledge('essay', {env:{},fetchImpl:()=>assert.fail()}), '')
  for (const fetchImpl of [
    async () => new Response('', {status:401}),
    async () => new Response('invalid'),
    async () => Response.json({results:[]}),
    async () => Response.json({unexpected:true}),
    async (_url, {signal}) => new Promise((resolve,reject) => {
      const timer = setTimeout(resolve, 1000)
      signal.addEventListener('abort', () => {clearTimeout(timer); reject(signal.reason)}, {once:true})
    }),
  ]) assert.equal(await searchEssayKnowledge('essay', {env,fetchImpl,timeoutMs:10}), '')
})
test('grade endpoint preserves JSON and only retrieves for advanced essays', async () => {
  Object.assign(process.env, env, {VERCEL:'1',DEEPSEEK_API_KEY:'fake',DEEPSEEK_BASE_URL:'http://deepseek',AI_RATE_LIMIT:'100',DATABASE_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'essay-rag-test-'))})
  const {requestHandler} = await import('../server/index.js')
  const server = http.createServer(requestHandler)
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  const realFetch = globalThis.fetch
  let retrievals=0, fail=false, messages
  globalThis.fetch = async (url, options) => {
    if (String(url).startsWith('http://knowledge')) {
      retrievals++
      return fail ? new Response('',{status:503}) : Response.json({results:[{text:'Use varied sentence structures.'}]})
    }
    assert.equal(url, 'http://deepseek/chat/completions')
    const body=JSON.parse(options.body)
    assert.deepEqual(body.response_format,{type:'json_object'})
    messages=body.messages
    return Response.json({choices:[{message:{content:JSON.stringify({score:12,items:[{original:'I like books.',corrected:'I enjoy books.',changes:[{from:'like',to:'enjoy',reason:'措辞更自然'}],explanation:'优化表达'}]})}}]})
  }
  try {
    for (const [type, mode, unavailable, expectedRetrievals, hasKnowledge] of [
      ['essay','advanced',false,1,true], ['essay','basic',false,1,false],
      ['translation','advanced',false,1,false], ['essay','advanced',true,2,false],
    ]) {
      fail=unavailable
      const response=await realFetch(`http://127.0.0.1:${server.address().port}/api/grade`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type,mode,text:'I like books.'})})
      assert.equal(response.status,200)
      const {result,record}=await response.json()
      assert.equal(result.items[0].original,'I like books.')
      assert.equal(result.items[0].changes[0].to,'enjoy')
      assert.ok(result.items[0].explanation)
      assert.deepEqual(record.result,result)
      assert.equal(retrievals,expectedRetrievals)
      assert.equal(messages[1].content.includes('Use varied sentence structures.'),hasKnowledge)
      if(hasKnowledge) assert.ok(messages[0].content.includes('不直接照搬范文'))
    }
  } finally {
    globalThis.fetch=realFetch
    await new Promise(resolve=>server.close(resolve))
  }
})
