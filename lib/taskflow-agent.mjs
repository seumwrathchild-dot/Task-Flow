import {tools,validate} from "../supabase/functions/taskflow-agent-read/scope.mjs";
const version = "2026-07-28";
export function createTaskFlowMcp({ownerEmail, runTaskTool}) {
  return async function POST(request) {
    const json = (body, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "no-store"}});
    const origin = request.headers.get("origin");
    if (request.headers.get("sec-fetch-site")==="cross-site" || (origin && origin!==new URL(request.url).origin)) return json({error:"Request origin is not allowed"},403);
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) return json({error:"JSON required"},415);
    if (Number(request.headers.get("content-length")||0)>8192) return json({error:"Request too large"},413);
    let raw;
    try { raw = await request.text(); } catch { return json({error: "Invalid request"}, 400); }
    if (raw.length > 8192) return json({error: "Request too large"}, 413);
    let rpc;
    try { rpc = JSON.parse(raw); } catch { return json({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}}, 400); }
    const id = rpc?.id ?? null;
    const error = (code,message) => json({jsonrpc:"2.0",id,error:{code,message}});
    const reply = result => json({jsonrpc:"2.0",id,result});
    const toolError = message => reply({isError:true,content:[{type:"text",text:message}]});
    if (!rpc || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") return error(-32600,"Invalid request");
    if (rpc.method === "server/discover") return reply({supportedVersions:[version],capabilities:{tools:{}},serverInfo:{name:"TaskFlow Scope 1",version:"1.0.0"}});
    if (rpc.method === "initialize") return reply({protocolVersion:rpc.params?.protocolVersion || version,capabilities:{tools:{}},serverInfo:{name:"TaskFlow Scope 1",version:"1.0.0"}});
    if (rpc.method === "notifications/initialized") return new Response(null,{status:202});
    if (rpc.method === "ping") return reply({});
    if (rpc.method === "tools/list") return reply({tools});
    if (rpc.method !== "tools/call") return error(-32601,"Method not found");
    // These headers are set by Sites Dispatch after authentication.
    const email = request.headers.get("oai-authenticated-user-email")?.trim().toLowerCase();
    const uid = request.headers.get("oai-authenticated-user-id")?.trim();
    if (!ownerEmail || !uid || email !== ownerEmail.trim().toLowerCase()) return toolError("This tool is available only to the authorized TaskFlow owner.");
    const op = rpc.params?.name;
    if (!tools.some(t=>t.name===op)) return error(-32602,"Unknown tool");
    let args;
    try { args=validate(op,rpc.params?.arguments ?? {}); }
    catch(e) { return error(-32602,e.message); }
    try {
      const data = await runTaskTool(op,args);
      if (data.error) return toolError(data.error);
      return reply({content:[{type:"text",text:JSON.stringify(data)}]});
    } catch { return toolError("TaskFlow could not confirm the operation. Re-read the task before retrying any edit."); }
  };
}
