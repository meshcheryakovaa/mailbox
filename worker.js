const DOMAIN = "meshcheryakov-a-a.ru";
const ORIGINS = new Set(["https://meshcheryakovaa.github.io", "https://mail.meshcheryakov-a-a.ru"]);
const ADDRESS = /^student[0-9]{1,20}@meshcheryakov-a-a\.ru$/;
const MAX_SIZE = 256 * 1024;
const LEGACY_TEST = "student0001@" + DOMAIN;
const encoder = new TextEncoder();
const hex = b => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const hash = async s => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(s))));
const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
function same(a,b) { let d = a.length ^ b.length; for(let i=0;i<Math.max(a.length,b.length);i++) d |= (a.charCodeAt(i)||0) ^ (b.charCodeAt(i)||0); return d===0; }
function json(data,status=200) { return new Response(JSON.stringify(data), {status, headers:{"Content-Type":"application/json; charset=utf-8"}}); }
function finish(res, origin) {
  const h = new Headers(res.headers);
  h.set("Cache-Control","no-store");
  h.set("X-Content-Type-Options","nosniff");
  h.set("Referrer-Policy","no-referrer");
  h.set("Vary","Origin");
  if (ORIGINS.has(origin)) {
    h.set("Access-Control-Allow-Origin",origin);
    h.set("Access-Control-Allow-Methods","GET, POST, DELETE, OPTIONS");
    h.set("Access-Control-Allow-Headers","Authorization, Content-Type");
  }
  return new Response(res.body,{status:res.status,headers:h});
}
async function auth(req,env) {
  const m = /^Bearer ([!-~]{32,128})$/.exec(req.headers.get("Authorization")||"");
  if (!m) return null;
  const token = m[1];
  if (typeof env.ADMIN_TOKEN === "string" && env.ADMIN_TOKEN.length >= 32 && same(await hash(token),await hash(env.ADMIN_TOKEN))) return {role:"admin"};
  if (!/^mbox_[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare("SELECT address FROM mailboxes WHERE token_hash=? AND active=1").bind(await hash(token)).first();
  return row ? {role:"student",address:row.address} : null;
}
async function body(req) {
  const reader=req.body?.getReader();
  if(!reader) throw new Error("invalid body");
  let parts=[],size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw new Error("too large");}parts.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
  return JSON.parse(new TextDecoder().decode(bytes));
}
async function api(req,env) {
  const url = new URL(req.url), p = url.pathname, method = req.method;
  if (p === "/health" && method === "GET") return json({ok:true});
  if (!p.startsWith("/api/")) return json({error:"Not found"},404);
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 32) return json({error:"Administrator secret not configured"},503);
  const user = await auth(req,env);
  if (!user) return json({error:"Invalid or revoked access key"},401);
  if(p==="/api/session" && method==="GET") return json(user);
  const admin=user.role==="admin";
  if(p==="/api/mailboxes" && method==="GET") {
    if(!admin) return json({error:"Forbidden"},403);
    const after=url.searchParams.get("after")||"";
    const {results}=await env.DB.prepare("SELECT address, created_at, active FROM mailboxes WHERE address>? ORDER BY address LIMIT 101").bind(after).all();
    const more=results.length>100; const items=results.slice(0,100);
    return json({items,next:more?items.at(-1).address:null});
  }
  if(p==="/api/mailboxes" && method==="POST") {
    if(!admin) return json({error:"Forbidden"},403);
    let count;try{count=(await body(req)).count;}catch{return json({error:"Invalid JSON"},400);}
    if(!Number.isInteger(count)||count<1||count>50) return json({error:"Count must be 1–50"},400);
    const created=[], statements=[];
    for(let i=0;i<count;i++){
      const n=BigInt("0x"+randomHex(8)).toString().padStart(20,"0");
      const address="student"+n+"@"+DOMAIN;
      const token="mbox_"+randomHex(32);
      created.push({address,token});
      statements.push(env.DB.prepare("INSERT INTO mailboxes(address,token_hash) VALUES(?,?)").bind(address,await hash(token)));
    }
    await env.DB.batch(statements);
    return json({items:created},201);
  }
  if(p==="/api/mailboxes/revoke" && method==="POST"){
    if(!admin)return json({error:"Forbidden"},403);
    let address;try{address=(await body(req)).address;}catch{return json({error:"Invalid JSON"},400);}
    if(typeof address!=="string"||!ADDRESS.test(address))return json({error:"Invalid address"},400);
    await env.DB.prepare("UPDATE mailboxes SET active=0 WHERE address=?").bind(address).run();
    return json({ok:true});
  }
  if(p==="/api/emails" && method==="GET"){
    const address=admin?(url.searchParams.get("recipient")||""):user.address;
    if(address&&!ADDRESS.test(address))return json({error:"Invalid address"},400);
    const before=url.searchParams.get("before");
    if(before!==null&&(!/^[1-9][0-9]{0,15}$/.test(before)||!Number.isSafeInteger(Number(before)))) return json({error:"Invalid cursor"},400);
    const where=[],args=[];
    if(address){where.push("recipient=?");args.push(address);}
    if(before){where.push("id<?");args.push(Number(before));}
    const {results}=await env.DB.prepare("SELECT id,recipient,sender,subject,received_at FROM emails"+(where.length?" WHERE "+where.join(" AND "):"")+" ORDER BY id DESC LIMIT 51").bind(...args).all();
    const items=results.slice(0,50);
    return json({items,next:results.length>50?items.at(-1).id:null});
  }
  const match=/^\/api\/emails\/([1-9][0-9]{0,15})$/.exec(p);
  if(match){
    const id=Number(match[1]);
    if(!Number.isSafeInteger(id)) return json({error:"Invalid id"},400);
    if(method==="GET"){
      const row=admin
        ?await env.DB.prepare("SELECT raw_message FROM emails WHERE id=?").bind(id).first()
        :await env.DB.prepare("SELECT raw_message FROM emails WHERE id=? AND recipient=?").bind(id,user.address).first();
      if(!row)return json({error:"Not found"},404);
      const raw=new Uint8Array(row.raw_message||[]);
      return new Response(raw,{headers:{"Content-Type":"application/octet-stream","Content-Disposition":"attachment; filename=message-"+id+".eml"}});
    }
    if(method==="DELETE"){
      if(!admin)return json({error:"Forbidden"},403);
      await env.DB.prepare("DELETE FROM emails WHERE id=?").bind(id).run();
      return json({ok:true});
    }
  }
  return json({error:"Not found"},404);
}
export default {
  async email(message,env){
    const recipient=message.to.toLowerCase();
    if(!ADDRESS.test(recipient)){message.setReject("Unknown recipient");return;}
    if(recipient!==LEGACY_TEST){
      const active=await env.DB.prepare("SELECT active FROM mailboxes WHERE address=? AND active=1").bind(recipient).first();
      if(!active){message.setReject("Unknown recipient");return;}
    }
    if(message.rawSize>MAX_SIZE){message.setReject("Message too large");return;}
    const raw=await new Response(message.raw).arrayBuffer();
    if(raw.byteLength>MAX_SIZE){message.setReject("Message too large");return;}
    await env.DB.prepare("INSERT INTO emails(recipient,sender,subject,raw_message) VALUES(?,?,?,?)").bind(recipient,message.from,message.headers.get("subject")||"",raw).run();
  },
  async fetch(req,env){
    const origin=req.headers.get("Origin");
    if(origin&&!ORIGINS.has(origin)) return finish(json({error:"Origin forbidden"},403),origin);
    if(req.method==="OPTIONS")return finish(new Response(null,{status:204}),origin);
    try{return finish(await api(req,env),origin);}
    catch{return finish(json({error:"Server error; check Worker bindings and schema"},500),origin);}
  }
};
