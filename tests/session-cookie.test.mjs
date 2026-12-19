import test from 'node:test';
import assert from 'node:assert/strict';
import {SESSION_COOKIE,readSessionCookie,sessionCookie} from '../lib/session-cookie.mjs';
const token='ab'.repeat(32);
test('production session is secure, HTTP-only, host-only and expires after 12 hours',()=>{
 const value=sessionCookie(token);
 assert.equal(value,`${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=43200`);
 assert.ok(!value.includes('Domain='));
 assert.equal(readSessionCookie(`other=1; ${SESSION_COOKIE}=${token}; theme=dark`),token);
});
test('malformed and client preview cookies cannot authenticate production',()=>{
 for(const value of ['',`${SESSION_COOKIE}=abc`,`${SESSION_COOKIE}=${token}extra`,`fake${SESSION_COOKIE}=${token}`,`taskflow-preview-session=${token}`])assert.equal(readSessionCookie(value),'');
 assert.throws(()=>sessionCookie('injected; cookie=value'));
});
test('logout clears the same host-only cookie with the same security flags',()=>{
 assert.equal(sessionCookie('',true),`${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
});
