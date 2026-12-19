export const SESSION_COOKIE='__Host-taskflow-session';
export const DEV_HTTP_SESSION_COOKIE='taskflow-session';
export const SESSION_SECONDS=12*60*60;
function extractToken(header,name) {
 const part=String(header).split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='));
 const value=part?.slice(name.length+1)||'';
 return /^[0-9a-f]{64}$/.test(value)?value:'';
}
export function readSessionCookie(header='',preview=false) {
 const name=preview?'taskflow-preview-session':SESSION_COOKIE;
 return extractToken(header,name);
}
export function readRequestSessionCookie(header='',{isHttps=true,preview=false}={}) {
 if(preview)return extractToken(header,'taskflow-preview-session');
 const hostToken=extractToken(header,SESSION_COOKIE);
 if(hostToken||isHttps)return hostToken;
 return extractToken(header,DEV_HTTP_SESSION_COOKIE);
}
export function sessionCookie(token,clear=false,preview=false) {
 if(!clear&&!/^[0-9a-f]{64}$/.test(token))throw new Error('Invalid session token');
 return `${preview?'taskflow-preview-session':SESSION_COOKIE}=${clear?'':token}; Path=/; HttpOnly;${preview?'':' Secure;'} SameSite=Lax; Max-Age=${clear?0:SESSION_SECONDS}`;
}
export function responseSessionCookie(token,{clear=false,isHttps=true,preview=false}={}) {
 if(!clear&&!/^[0-9a-f]{64}$/.test(token))throw new Error('Invalid session token');
 const maxAge=clear?0:SESSION_SECONDS;
 if(preview){
  return `taskflow-preview-session=${clear?'':token}; Path=/; HttpOnly;${isHttps?' Secure; SameSite=None; Partitioned;':' SameSite=Lax;'} Max-Age=${maxAge}`;
 }
 if(isHttps){
  return `${SESSION_COOKIE}=${clear?'':token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${maxAge}`;
 }
 return `${DEV_HTTP_SESSION_COOKIE}=${clear?'':token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}
