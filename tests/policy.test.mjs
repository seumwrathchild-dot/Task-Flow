import test from 'node:test';
import assert from 'node:assert/strict';
import {canAccessTask,taskPatch,requireAdmin,pushEndpointAllowed} from '../supabase/functions/taskflow-sites-api/policy.mjs';
const member={id:'member-a',role:'member'},admin={id:'manager',role:'admin'};
const task={id:'task',status:'open',assigned_to:'member-a',assignees:['member-a','member-b']};
test('members cannot access another team member’s task',()=>{
 assert.equal(canAccessTask({id:'outsider',role:'member'},task),false);
 assert.throws(()=>taskPatch({id:'outsider',role:'member'},task,{name:'changed'}),/not assigned/);
 assert.equal(canAccessTask(admin,task),true);
});
test('closing preserves original assignees and records closing date',()=>{
 const patch=taskPatch(member,task,{status:'closed'});
 assert.equal(patch.status,'closed');assert.ok(patch.closed_at);
 assert.equal('assignees'in patch,false);assert.deepEqual(task.assignees,['member-a','member-b']);
});
test('members cannot approve management completion or change assignees',()=>{
 assert.throws(()=>taskPatch(member,task,{status:'management_complete'}),/management completion/);
 assert.throws(()=>taskPatch(member,task,{assignees:['manager']}),/not permitted/);
 assert.throws(()=>requireAdmin(member),/Management permission/);
});
test('management-completed tasks stay locked for members',()=>{
 assert.throws(()=>taskPatch(member,{...task,status:'management_complete'},{status:'open'}),/Only management/);
 assert.equal(taskPatch(admin,{...task,status:'management_complete'},{status:'open'}).closed_at,null);
});
test('status changes clear stale completion dates',()=>{
 const patch=taskPatch(member,task,{status:'in_progress'});
 assert.equal(patch.closed_at,null);assert.equal(patch.completed_at,null);
});
test('untrusted fields and oversized names are rejected',()=>{
 assert.throws(()=>taskPatch(member,task,{created_by:'other'}),/not permitted/);
 assert.throws(()=>taskPatch(member,task,{name:'x'.repeat(501)}),/500/);
});
test('push endpoints must belong to supported push providers',()=>{
 assert.equal(pushEndpointAllowed('https://fcm.googleapis.com/fcm/send/id'),true);
 assert.equal(pushEndpointAllowed('https://updates.push.services.mozilla.com/wpush/v2/id'),true);
 assert.equal(pushEndpointAllowed('https://web.push.apple.com/endpoint'),true);
 for(const endpoint of ['http://fcm.googleapis.com/id','https://fcm.googleapis.com.evil.example/id','https://127.0.0.1/id','https://example.com/id'])assert.equal(pushEndpointAllowed(endpoint),false);
});
