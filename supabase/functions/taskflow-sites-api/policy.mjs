export class AccessError extends Error {
  constructor(message, status=403) { super(message); this.status=status; }
}
export const isUuid = value => typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export const canAccessTask = (user,task) => !!task && (user.role==='admin' || task.assigned_to===user.id || (task.assignees||[]).includes(user.id));
export function requireAdmin(user) { if(user.role!=='admin') throw new AccessError('Management permission required.'); }
export function taskPatch(user, task, input) {
  if(!canAccessTask(user,task)) throw new AccessError('This task is not assigned to you.');
  const allowed = ['name','details','deadline','status'];
  if(user.role==='admin') allowed.push('assignees','assigned_to');
  if(Object.keys(input).some(k=>!allowed.includes(k))) throw new AccessError('This task change is not permitted.',400);
  if(task.status==='management_complete' && user.role!=='admin') throw new AccessError('Management has completed this task. Only management can reopen it.');
  const patch={...input};
  if('name' in patch && (typeof patch.name!=='string' || !patch.name.trim() || patch.name.length>500)) throw new AccessError('Enter a task name of up to 500 characters.',400);
  if('details' in patch && patch.details!==null && (typeof patch.details!=='string'||patch.details.length>20000)) throw new AccessError('Task details are too long.',400);
  if(patch.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(patch.deadline)) throw new AccessError('Invalid deadline.',400);
  if('status' in patch) {
    if(!['open','in_progress','completed','closed'].includes(patch.status)) throw new AccessError('Use the management completion action for final approval.',400);
    patch.completed_at=patch.status==='completed'?new Date().toISOString():null;
    patch.closed_at=patch.status==='closed'?new Date().toISOString():null;
  }
  return patch;
}
export function pushEndpointAllowed(endpoint) {
  try { const u=new URL(endpoint); return u.protocol==='https:' && !u.username && !u.password && (u.hostname==='fcm.googleapis.com' || u.hostname.endsWith('.push.services.mozilla.com') || u.hostname==='updates.push.services.mozilla.com' || u.hostname==='web.push.apple.com' || u.hostname.endsWith('.notify.windows.com')); } catch { return false; }
}
