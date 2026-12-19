import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTaskFlowMcp} from '../lib/taskflow-agent.mjs';
import {validate} from '../supabase/functions/taskflow-agent-read/scope.mjs';
const owner = {'oai-authenticated-user-id':'site-owner','oai-authenticated-user-email':'owner@example.com'};
const rpc = (method, params, headers) => new Request('https://taskflow.example/mcp',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
const call = (name,args,headers) => rpc('tools/call',{name,arguments:args},headers);
const run = async (req,handler=createTaskFlowMcp({ownerEmail:'owner@example.com',runTaskTool:async(op,args)=>({op,args})})) => (await handler(req)).json();
const unwrap=r=>JSON.parse(r.result.content[0].text);
test('discovery exposes TaskFlow only; no raw SQL, delete or bulk tools', async () => {
  const r = await run(rpc('tools/list'));
  assert.deepEqual(r.result.tools.map(t=>[t.name,t.annotations.readOnlyHint]),[['list_tasks',true],['get_task',true],['update_task',false],['add_task_note',false]]);
});
test('anonymous, another signed-in user and cross-origin calls never reach backend', async () => {
  const handler=createTaskFlowMcp({ownerEmail:'owner@example.com',runTaskTool:async()=>assert.fail('called upstream')});
  for(const headers of [undefined,{'oai-authenticated-user-email':'owner@example.com'},{...owner,'oai-authenticated-user-email':'another@example.com'}]) {
    assert.equal((await run(call('list_tasks',{},headers),handler)).result.isError,true);
    assert.equal((await run(call('add_task_note',{code:'TSK-1234',note:'test'},headers),handler)).result.isError,true);
  }
  assert.equal((await handler(call('list_tasks',{}, {...owner,origin:'https://other.example'}))).status,403);
});
test('lists all active TaskFlow items and can filter to owner and hashtag', async () => {
  assert.deepEqual(unwrap(await run(call('list_tasks',{},owner))).args,{status:'active',offset:0,mine_only:false});
  assert.deepEqual(unwrap(await run(call('list_tasks',{hashtag:'#Mirpur',mine_only:true},owner))).args,{status:'active',offset:0,hashtag:'mirpur',mine_only:true});
});
test('single-task edit and note validation rejects unsupported operations and dates', async () => {
  const a={code:'TSK-1234',expected_status:'open',patch:{deadline:'2026-12-06',status:'in_progress'}};
  assert.deepEqual(unwrap(await run(call('update_task',a,owner))).args,a);
  for (const patch of [{deadline:'2026-02-30'},{status:'closed'},{assigned_to:'another'},{},{sql:'DROP'}]) assert.throws(()=>validate('update_task',{...a,patch}));
  assert.throws(()=>validate('update_task',{...a,expected_status:'closed'}));
  assert.throws(()=>validate('add_task_note',{code:['TSK-1234','TSK-5678'],note:'test'}));
  assert.throws(()=>validate('delete_task',{code:'TSK-1234'}));
  assert.throws(()=>validate('list_tasks',{table:'tt_profiles'}));
  assert.deepEqual(validate('add_task_note',{code:'TSK-1234',note:' test '}),{code:'TSK-1234',note:'test'});
});
test('internal upstream failures do not leak database details', async () => {
  const handler=createTaskFlowMcp({ownerEmail:'owner@example.com',runTaskTool:async()=>{throw Error('private detail')}});
  const r=await run(call('list_tasks',{},owner),handler);
  assert.equal(r.result.isError,true);
  assert.doesNotMatch(JSON.stringify(r),/private detail/);
});
