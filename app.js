"use strict";
const $=id=>document.getElementById(id);
let endpoint="",key="",user=null,epoch=0,mailCursor=null,boxCursor=null,selected=null,rawMessage=null,filter="",loadingMail=false,loadingBoxes=false;
const status=s=>{$("status").textContent=s;};
function el(tag,text,cls){const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;return node;}
function validEndpoint(s){const u=new URL(s);if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||u.pathname!=="/"||!(/^student-mail-api\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname)||u.hostname==="api.mail.meshcheryakov-a-a.ru"))throw new Error("Укажите точный HTTPS-адрес Worker student-mail-api из Cloudflare.");return u.origin;}
async function api(path,method="GET",data,raw=false){
  const generation=epoch;
  const r=await fetch(endpoint+path,{method,headers:{Authorization:"Bearer "+key,...(data?{"Content-Type":"application/json"}:{})},body:data?JSON.stringify(data):undefined,cache:"no-store",credentials:"omit",redirect:"error",referrerPolicy:"no-referrer"});
  if(generation!==epoch)throw new Error("Сеанс завершён");
  if(!r.ok){let msg="Ошибка API ("+r.status+")";try{msg=(await r.json()).error||msg;}catch{}throw new Error(msg);}
  const result=await (raw?r.arrayBuffer():r.json());
  if(generation!==epoch)throw new Error("Сеанс завершён");
  return result;
}
function clearDetail(){selected=null;rawMessage=null;$("detail").hidden=true;for(const id of ["subject","metadata","body","links"])$(id).replaceChildren();}
function clearKeys(){$("credentials").value="";$("issued").hidden=true;}
function logout(){epoch++;endpoint="";key="";user=null;mailCursor=null;boxCursor=null;filter="";loadingMail=false;loadingBoxes=false;$("key").value="";$("filter").value="";$("messages").replaceChildren();$("boxes").replaceChildren();clearDetail();clearKeys();$("workspace").hidden=true;$("admin").hidden=true;$("logout").hidden=true;$("login").hidden=false;status("");}
function report(e){if(user||!$("login").hidden)status(e.message||"Ошибка");}
async function busy(button,fn){if(button.disabled)return;button.disabled=true;const g=epoch;try{await fn();}catch(e){if(g===epoch)report(e);}finally{button.disabled=false;}}
$("loginForm").addEventListener("submit",e=>{e.preventDefault();busy(e.submitter,async()=>{
  endpoint=validEndpoint($("endpoint").value.trim());key=$("key").value.trim();$("key").value="";
  try{user=await api("/api/session");}catch(e){key="";endpoint="";throw e;}
  $("login").hidden=true;$("workspace").hidden=false;$("logout").hidden=false;
  $("admin").hidden=user.role!=="admin";$("filterForm").hidden=user.role!=="admin";$("deleteMessage").hidden=user.role!=="admin";
  $("who").textContent=user.role==="admin"?"Кабинет администратора":"Ваш почтовый ящик";
  $("address").textContent=user.address||"Управление учебными адресами";
  status("Вход выполнен.");await loadMail(true);
});});
$("logout").onclick=logout;
function decodedBytes(s){return Uint8Array.from(s,c=>c.charCodeAt(0)&255);}
function decodeBytes(bytes,charset="utf-8"){try{return new TextDecoder(charset).decode(bytes);}catch{return new TextDecoder().decode(bytes);}}
function qp(s){return decodedBytes(s.replace(/=\r?\n/g,"").replace(/=([0-9a-f]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16))));}
function words(s){return String(s||"").replace(/(\?=)\s+(=\?)/g,"$1$2").replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi,(all,charset,enc,data)=>{try{return decodeBytes(enc.toLowerCase()==="b"?decodedBytes(atob(data)):qp(data.replace(/_/g," ")),charset);}catch{return all;}});}
function binary(buffer){const bytes=new Uint8Array(buffer);let out="";for(let i=0;i<bytes.length;i+=8192)out+=String.fromCharCode(...bytes.subarray(i,i+8192));return out;}
function mime(raw,depth=0){
  if(depth>12)return [];
  const split=/\r?\n\r?\n/.exec(raw);if(!split)return [];
  const headers={};for(const line of raw.slice(0,split.index).replace(/\r?\n[ \t]+/g," ").split(/\r?\n/)){const i=line.indexOf(":");if(i>0)headers[line.slice(0,i).toLowerCase()]=line.slice(i+1).trim();}
  const b=raw.slice(split.index+split[0].length),ct=headers["content-type"]||"text/plain";
  if(/^multipart\//i.test(ct)){
    const m=/;\s*boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(ct);if(!m)return [];
    const marker="--"+(m[1]||m[2]),parts=[];let current=null;
    for(const line of b.split(/\r?\n/)){const clean=line.trimEnd();if(clean===marker||clean===marker+"--"){if(current!==null)parts.push(current.join("\r\n"));current=clean===marker?[]:null;if(clean===marker+"--")break;}else if(current!==null)current.push(line);}
    return parts.flatMap(part=>mime(part,depth+1));
  }
  if(!/^text\/(plain|html)(?:;|$)/i.test(ct)||/^attachment/i.test(headers["content-disposition"]||""))return [];
  const ch=/;\s*charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(ct),charset=ch?.[1]||ch?.[2]||"utf-8";
  try{const encoding=(headers["content-transfer-encoding"]||"").toLowerCase();const bytes=encoding==="base64"?decodedBytes(atob(b.replace(/\s/g,""))):encoding==="quoted-printable"?qp(b):decodedBytes(b);return [{html:/^text\/html/i.test(ct),text:decodeBytes(bytes,charset)}];}catch{return [];}
}
function save(name,bytes,type){const url=URL.createObjectURL(new Blob([bytes],{type})),a=el("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function copy(s){await navigator.clipboard.writeText(s);status("Скопировано.");}
function renderMail(item){const b=el("button",null,"message-btn");b.append(el("strong",words(item.subject)||"(Без темы)"),el("small",item.sender+" → "+item.recipient),el("small",item.received_at+" UTC"));b.onclick=()=>busy(b,()=>openMail(item));$("messages").append(b);}
async function loadMail(reset){
  if(loadingMail)return;loadingMail=true;const g=epoch;
  try{
    if(reset){mailCursor=null;$("messages").replaceChildren();clearDetail();}
    const q=new URLSearchParams();if(filter)q.set("recipient",filter);if(mailCursor)q.set("before",mailCursor);
    const data=await api("/api/emails?"+q);
    for(const item of data.items)renderMail(item);
    if(reset&&!data.items.length)$("messages").append(el("p","Входящих писем пока нет."));
    mailCursor=data.next;$("more").hidden=!mailCursor;
  }finally{if(g===epoch)loadingMail=false;}
}
async function openMail(item){
  const bytes=await api("/api/emails/"+item.id,"GET",null,true);
  rawMessage=bytes;selected=item;
  const parts=mime(binary(bytes)),plain=parts.filter(p=>!p.html).map(p=>p.text).join("\n\n"),html=parts.filter(p=>p.html).map(p=>p.text).join("\n\n");
  $("subject").textContent=words(item.subject)||"(Без темы)";
  $("metadata").textContent=item.sender+" → "+item.recipient+" · "+item.received_at+" UTC";
  $("body").textContent=plain||html||"Не удалось декодировать текстовую часть. Скачайте исходное письмо .eml.";
  $("links").replaceChildren();
  const links=[...new Set((plain+"\n"+html.replace(/&amp;/gi,"&")).match(/https?:\/\/[^\s<>"']+/gi)||[])].slice(0,20);
  if(links.length)$("links").append(el("p","Ссылки из письма. Проверьте адрес сайта Moodle перед открытием; ссылки не открываются автоматически."));
  for(const link of links){const row=el("div",null,"entry"),b=el("button","Копировать");b.onclick=()=>busy(b,()=>copy(link));row.append(el("span",link),b);$("links").append(row);}
  $("detail").hidden=false;$("detail").scrollIntoView({block:"start"});
}
$("closeMessage").onclick=clearDetail;
$("downloadMessage").onclick=()=>{if(rawMessage&&selected)save("message-"+selected.id+".eml",rawMessage,"application/octet-stream");};
$("deleteMessage").onclick=()=>busy($("deleteMessage"),async()=>{if(!selected||!confirm("Удалить это письмо без возможности восстановления?"))return;await api("/api/emails/"+selected.id,"DELETE");clearDetail();await loadMail(true);});
$("refresh").onclick=()=>busy($("refresh"),()=>loadMail(true));
$("more").onclick=()=>busy($("more"),()=>loadMail(false));
$("filterForm").onsubmit=e=>{e.preventDefault();busy(e.submitter,async()=>{filter=$("filter").value.trim().toLowerCase();await loadMail(true);});};
$("createForm").onsubmit=e=>{e.preventDefault();busy(e.submitter,async()=>{
  if(!$("issued").hidden&&!confirm("Предыдущие ключи будут скрыты. Вы их сохранили?"))return;
  const count=Number($("count").value),result=await api("/api/mailboxes","POST",{count});
  $("credentials").value="email\taccess_key\n"+result.items.map(x=>x.address+"\t"+x.token).join("\n");
  $("issued").hidden=false;status("Создано адресов: "+result.items.length+". Сохраните ключи.");
  await loadBoxes(true);
});};
$("copyKeys").onclick=()=>busy($("copyKeys"),()=>copy($("credentials").value));
$("saveKeys").onclick=()=>save("student-mail-keys.tsv",$("credentials").value,"text/tab-separated-values;charset=utf-8");
$("clearKeys").onclick=()=>{if(confirm("Ключи сохранены? Повторно получить их нельзя."))clearKeys();};
async function loadBoxes(reset){
  if(loadingBoxes)return;loadingBoxes=true;const g=epoch;
  try{
    if(reset){boxCursor=null;$("boxes").replaceChildren();}
    const data=await api("/api/mailboxes"+(boxCursor?"?after="+encodeURIComponent(boxCursor):""));
    for(const item of data.items){
      const row=el("div",null,"entry"),info=el("div"),actions=el("div",null,"bar");
      info.append(el("strong",item.address),el("p",item.active?"Активен":"Отключён"));
      const view=el("button","Письма");view.onclick=()=>busy(view,async()=>{filter=item.address;$("filter").value=filter;await loadMail(true);});
      actions.append(view);
      if(item.active){const revoke=el("button","Отключить","danger");revoke.onclick=()=>busy(revoke,async()=>{if(!confirm("Отключить доступ и приём писем для "+item.address+"?"))return;await api("/api/mailboxes/revoke","POST",{address:item.address});await loadBoxes(true);});actions.append(revoke);}
      row.append(info,actions);$("boxes").append(row);
    }
    if(reset&&!data.items.length)$("boxes").append(el("p","Адреса ещё не созданы."));
    boxCursor=data.next;$("moreBoxes").hidden=!boxCursor;
  }finally{if(g===epoch)loadingBoxes=false;}
}
$("loadBoxes").onclick=()=>busy($("loadBoxes"),()=>loadBoxes(true));
$("moreBoxes").onclick=()=>busy($("moreBoxes"),()=>loadBoxes(false));
