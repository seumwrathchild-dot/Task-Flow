import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {reportArguments} from '../supabase/functions/taskflow-password-api/report-policy.mjs';

const admin={id:'admin',role:'admin'},request={from:'2026-10-01',to:'2026-10-30',kind:'activity'};
test('reports require management and reject malformed ranges and pagination',()=>{
 assert.throws(()=>reportArguments(request,{role:'member'}),/Management/);
 for(const patch of [{from:'2026-02-30'},{to:'2026-09-01'},{kind:'unknown'},{offset:-1},{offset:1.5},{limit:501},{include_closed:'false'},{as_of:'invalid'}])assert.throws(()=>reportArguments({...request,...patch},admin));
 assert.deepEqual(reportArguments(request,admin),{p_from:request.from,p_to:request.to,p_kind:'activity',p_offset:0,p_limit:50,p_include_closed:true,p_as_of:null});
});

const html=fs.readFileSync(new URL('../lib/tracker.html',import.meta.url),'utf8');
const reports=html.slice(html.indexOf('// ---------- DATE-RANGE REPORTS ----------'),html.indexOf('let notificationSettingsData='));
const row={task_code:'TSK-1',task_name:'বাংলা task',assigned_names:'Member A, Member B',actor_name:'Member A',event_type:'comment_insert',update_text:'Actual update, with "quotes"\nand a second line',created_at:'2026-10-29T18:30:00Z',last_update_at:null};
function fixture(api){const ctx=vm.createContext({Intl,Date,Number,String,Array,JSON,Promise,Error,Blob,currentUser:admin,currentTab:'reports',todayISO:()=> '2026-10-30',renderReportResults:()=>{},showError:m=>{throw new Error(m)},trackerApi:api});vm.runInContext(reports,ctx);vm.runInContext('renderReportResults=()=>{}',ctx);return ctx;}
test('requested columns, update content and Bangladesh dates survive report mapping',()=>{
 const ctx=fixture();ctx.row=row;
 assert.deepEqual(Array.from(vm.runInContext("reportHeaders('activity')",ctx)),['SL','Task Number','Task Name','Assigned Person','Update Type','Update']);
 assert.deepEqual(Array.from(vm.runInContext("reportHeaders('no_update')",ctx)),['SL','Task Number','Task Name','Assigned Person','Last Update Date']);
 const values=vm.runInContext("reportRowValues(row,1,'activity')",ctx);
 assert.match(values[5],/30 Oct 2026/);assert.match(values[5],/Actual update, with "quotes"\nand a second line/);assert.equal(values[4],'Added update');
 assert.match(vm.runInContext("reportRowValues(row,1,'no_update')[4]",ctx),/^Never updated/);
});
test('CSV blocks formula execution and quotes commas, line breaks and quotes',()=>{
 const ctx=fixture();ctx.value='  =HYPERLINK("bad")';
 assert.equal(vm.runInContext('reportCsvCell(value)',ctx),'"\'  =HYPERLINK(""bad"")"');
 ctx.value='বাংলা, "update"\nnext';assert.equal(vm.runInContext('reportCsvCell(value)',ctx),'"বাংলা, ""update""\nnext"');
});
test('download includes all pages with one snapshot and continuous SL values',async()=>{
 const calls=[],ctx=fixture(async p=>{calls.push(p);return {data:{rows:Array.from({length:p.offset===0?500:1},()=>row),total:501,as_of:'2026-10-30T12:00:00Z'}};});
 let output;ctx.saveBlob=(blob,name)=>{output={blob,name}};
 vm.runInContext("reportState={kind:'activity',from:'2026-10-01',to:'2026-10-30',includeClosed:true,loading:false,exporting:false,data:{rows:[{}],as_of:'2026-10-30T12:00:00Z'}}",ctx);
 await vm.runInContext("downloadReport('csv')",ctx);
 assert.equal(calls.length,2);assert.deepEqual(calls.map(p=>p.offset),[0,500]);assert.ok(calls.every(p=>p.as_of==='2026-10-30T12:00:00Z'));
 assert.match(output.name,/2026-10-01_to_2026-10-30.csv$/);assert.match(await output.blob.text(),/"501","TSK-1"/);
});
