import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const html=fs.readFileSync(new URL('../lib/tracker.html',import.meta.url),'utf8');
const code=html.slice(html.indexOf('function taskUpdateRecency('),html.indexOf('function sortByColumn('));
function fixture(){const ctx=vm.createContext({Intl,Date,Math,Number,todayISO:()=> '2026-10-30',updateRecencyFilter:'all',escapeHtml:s=>String(s).replaceAll('"','&quot;'),reportDate:()=> '30 Oct 2026, 12:01 am'});vm.runInContext(code,ctx);return ctx;}
test('update age follows Bangladesh calendar boundaries and saved timestamps',()=>{
 const ctx=fixture();
 for(const [timestamp,label,bucket] of [
  ['2026-10-29T18:00:00Z','Updated today','today'],
  ['2026-10-29T17:59:59.999Z','Updated 1 day ago','previous'],
  ['2026-10-25T10:00:00Z','Updated 5 days ago','previous'],
  [null,'No updates yet','never'],
 ]){
  ctx.task={last_update_at:timestamp,created_at:'2026-10-30T08:00:00Z',entry_date:'2026-10-01'};
  const value=vm.runInContext('taskUpdateRecency(task)',ctx);assert.equal(value.label,label);assert.equal(value.bucket,bucket);
 }
 ctx.task={last_update_at:'2024-02-28T18:01:00Z'};assert.equal(vm.runInContext("taskUpdateRecency(task,'2024-03-01').label",ctx),'Updated 1 day ago');
});
test('today has a green-tick marker and each filter keeps the right tasks',()=>{
 const ctx=fixture();ctx.tasks=[{id:'today',last_update_at:'2026-10-30T08:00:00Z'},{id:'old',last_update_at:'2026-10-25T08:00:00Z'},{id:'none',last_update_at:null}];
 assert.match(vm.runInContext('taskUpdateAgeHtml(tasks[0])',ctx),/class="update-age today".*class="update-tick".*✓.*Updated today/);
 assert.doesNotMatch(vm.runInContext('taskUpdateAgeHtml(tasks[1])',ctx),/update-tick/);
 for(const [filter,expected] of [['all',['today','old','none']],['today',['today']],['previous',['old']],['never',['none']]]){
  ctx.updateRecencyFilter=filter;assert.deepEqual(Array.from(vm.runInContext('tasks.filter(matchesUpdateRecencyFilter).map(t=>t.id)',ctx)),expected);
 }
});
test('update filter changes redraw from the full cached list and close the open task',()=>{
 const ctx=fixture();ctx.cachedTileTasks=[{id:'a'},{id:'b'}];let received;ctx.renderTaskList=tasks=>{received=tasks};ctx.expandedTaskId='a';ctx.editingTaskId='b';
 vm.runInContext("selectUpdateRecency('previous')",ctx);assert.equal(ctx.updateRecencyFilter,'previous');assert.equal(received,ctx.cachedTileTasks);assert.equal(ctx.expandedTaskId,null);assert.equal(ctx.editingTaskId,null);
});
