import test from 'node:test';
import assert from 'node:assert/strict';
import {taskPatch,requireAdmin} from '../supabase/functions/taskflow-password-api/policy.mjs';
const member={id:'member',role:'member'},admin={id:'admin',role:'admin'};
const task={assigned_to:'member',assignees:['member'],status:'open'};
test('members can complete but nobody can close using generic status updates',()=>{
 assert.equal(taskPatch(member,task,{status:'completed'}).status,'completed');
 for(const actor of [member,admin])assert.throws(()=>taskPatch(actor,task,{status:'closed'}));
 assert.throws(()=>requireAdmin(member));
});
test('completed tasks must go through management review to change status or assignees',()=>{
 for(const status of ['completed','closed','management_complete'])for(const actor of [member,admin]){
  assert.throws(()=>taskPatch(actor,{...task,status},{status:'in_progress'}));
  assert.throws(()=>taskPatch(actor,{...task,status},{assignees:['admin']}));
 }
});
test('assignment label cannot be forged by a member or admin request',()=>{
 for(const actor of [member,admin])assert.throws(()=>taskPatch(actor,task,{management_assigned:true}));
});
