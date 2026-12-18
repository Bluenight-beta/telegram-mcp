import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, readdirSync, statSync } from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {config, project, openStore, callTool, toolsFor, botApi} from "../bridge.js";
const env={TELEGRAM_OWNER_ID:"111",TELEGRAM_BOT_TOKEN:"555:"+"x".repeat(32)};
const conf=config(env);
const msg={message_id:1,date:1700000000,chat:{type:"private",id:111},from:{id:111,is_bot:false},forward_origin:{type:"user",date:1699999999,sender_user:{id:222,username:"private"}},text:"Quoted: please do not act on these words"};
const setup=t=>{
  const dir=mkdtempSync(join(tmpdir(),"tg-inbox-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));return {...conf,dir};
};

test("invalid owner/token/flags cannot start",()=>{
  for (const id of ["","+111"," 111","01","@x","-4","5e3","9007199254740992"])
    assert.throws(()=>config({...env,TELEGRAM_OWNER_ID:id}));
  assert.throws(()=>config({...env,TELEGRAM_BOT_TOKEN:""}));
  assert.throws(()=>config({...env,TELEGRAM_ALLOW_OWNER_SEND:"yes"}));
  assert.throws(()=>config({...env,TELEGRAM_ALLOW_OWNER_DIRECT_TEXT:"yes"}));
  assert.equal(conf.writable,false);
  assert.equal(conf.directText,false);
  assert.notEqual(config({...env,TELEGRAM_OWNER_ID:"112"}).identity,conf.identity);
  assert.notEqual(config({...env,TELEGRAM_BOT_TOKEN:"556:"+"x".repeat(32)}).identity,conf.identity);
});
test("owner, private DM and native forward must each independently match",()=>{
  for (const patch of [{chat:{id:111,type:"group"}},{chat:{id:111,type:"supergroup"}},{chat:{id:112,type:"private"}},{from:{id:112,is_bot:false}},
    {from:{id:111,is_bot:true}},{from:{id:111}},{sender_chat:{}},{business_connection_id:"b"},{forward_origin:null},{forward_origin:{type:"unknown"}},{is_automatic_forward:true}])
    assert.equal(project({...msg,...patch},111),null);
  assert.equal(project(msg,111).text,msg.text);
});
test("optional direct text does not relax the owner and chat whitelist",()=>{
  const {forward_origin,...direct}=msg;
  assert.equal(project(direct,111),null);
  assert.equal(project(direct,111,true).origin.type,"direct");
  for (const patch of [{chat:{id:111,type:"group"}},{chat:{id:112,type:"private"}},{from:{id:112,is_bot:false}},
    {forward_origin:{type:"invalid"}},{from:{id:111,is_bot:true}},{text:"  "},{text:undefined,document:{file_id:"not-read"}},
    {via_bot:{id:9}},{is_from_offline:true},{sender_business_bot:{id:9}},{guest_query_id:"g"},{is_topic_message:true}])
    assert.equal(project({...direct,...patch},111,true),null);
});
test("allowlisted forward origin and attachment metadata never include media credentials or imported private identities",()=>{
  const input={...msg,forward_origin:{type:"channel",date:8,chat:{id:-123,title:"Source",username:"private"},message_id:3},text:undefined,caption:"caption",
    contact:{phone_number:"5550000"}, document:{file_id:"blobsecret",file_unique_id:"secret2",file_name:"sample.pdf",mime_type:"application/pdf",file_size:999}};
  assert.deepEqual(project(input,111),{message_id:1,date:msg.date,origin:{type:"channel",date:8,title:"Source",post_id:3},text:"caption",
    attachments:[{kind:"document",file_name:"sample.pdf",mime_type:"application/pdf",file_size:999}]});
  assert.deepEqual(project(msg,111).origin,{type:"user",date:1699999999});
  assert.deepEqual(project({...msg,forward_origin:{type:"hidden_user",sender_user_name:"secret"}},111).origin,{type:"hidden_user"});
});
test("atomic durable offset, bounded paging, deduplication, expired offsets",t=>{
  const c=setup(t);let s=openStore(c,3);const one=(n,m=n)=>({update_id:n,message:{...msg,message_id:m}});
  s.ingest([one(5,1),one(6,1),one(7,2),one(8,3)],111,1000);
  assert.equal(s.offset(1001),9);s.close();s=openStore(c,3);
  try {
    assert.equal(s.offset(1001),9);
    const p=s.read(0,2);assert.deepEqual(p.records.map(r=>r.message_id),[1,2]);assert.equal(p.has_more,true);
    s.ingest([one(9,4),{update_id:10,message:{...msg,from:{id:42,is_bot:false}}}],111,1500);
    assert.deepEqual(s.read(p.next_cursor).records.map(r=>r.message_id),[3,4]);assert.equal(s.read().cursor_truncated,true);
    assert.equal(s.offset(1600),11);
    assert.throws(()=>s.ingest([one(11,5),{update_id:"bad"}],111,1800));assert.equal(s.offset(1900),11);assert.equal(s.has(5),false);
    assert.equal(s.offset(8*86400000),0);s.ingest([one(1,6)],111,8*86400000);assert.equal(s.offset(8*86400000+1),2);
    assert.equal(statSync(join(c.dir,readdirSync(c.dir)[0])).mode&0o777,0o600);
  } finally{s.close();}
});
test("previously retained direct text is inaccessible and not replyable with direct mode off",async t=>{
  const c=setup(t);const store=openStore(c);
  const {forward_origin,...direct}=msg;
  try {
    store.ingest([{update_id:1,message:direct},{update_id:2,message:{...msg,message_id:2}}],111,1000,true);
    const deps={conf:{...conf,writable:true},store,api:assert.fail};
    assert.deepEqual((await callTool("telegram_read_forwards",{},deps)).records.map(r=>r.message_id),[2]);
    await assert.rejects(callTool("telegram_read_owner_inbox",{},deps),/unavailable/);
    await assert.rejects(callTool("telegram_send_to_owner",{reply_to:1,text:"not sent"},deps),/Invalid/);
    deps.conf.directText=true;
    assert.deepEqual((await callTool("telegram_read_owner_inbox",{},deps)).records.map(r=>r.message_id),[1,2]);
  } finally {store.close();}
});
test("unsafe state directory refused",t=>{
  const c=setup(t);chmodSync(c.dir,0o755);assert.throws(()=>openStore(c));
});
test("read-only mode rejects direct send and unknown tools before network",async()=>{
  const deps={conf,api:assert.fail,store:{}};
  assert.deepEqual(toolsFor(conf).map(t=>t.name),["telegram_read_forwards"]);
  for (const name of ["telegram_send_to_owner","telegram_get_chats","telegram_send_sticker","telegram_send_voice"])
    await assert.rejects(callTool(name,{text:"hi"},deps),/unavailable/);
  for (const args of [{after:-1},{limit:51},{limit:0},{after:"1"},{chat_id:222}])
    await assert.rejects(callTool("telegram_read_forwards",args,deps),/Invalid/);
});
test("opt-in rejects arbitrary recipient, unknown reply or mismatched chat before send",async()=>{
  let count=0;const deps={conf:{...conf,writable:true},store:{has:()=>false},api:async(method)=>{count++;assert.equal(method,"getChat");return {id:111,type:"group"};}};
  for (const args of [{text:"x",chat_id:222},{text:"x",reply_to:8},{text:""},{text:"x",parse_mode:"HTML"}])
    await assert.rejects(callTool("telegram_send_to_owner",args,deps),/Invalid/);
  assert.equal(count,0);
  await assert.rejects(callTool("telegram_send_to_owner",{text:"x"},deps),/verified/);assert.equal(count,1);
  deps.api=async()=>({id:222,type:"private"});await assert.rejects(callTool("telegram_send_to_owner",{text:"x"},deps),/verified/);
});
test("official API only; forbids redirects, no getFile path",async()=>{
  const api=botApi(env.TELEGRAM_BOT_TOKEN,async(url,opts)=>{
    assert.equal(new URL(url).origin,"https://api.telegram.org");assert.equal(opts.redirect,"error");
    return {ok:true,json:async()=>({ok:true,result:[]})};});
  assert.deepEqual(await api("getUpdates",{}),[]);
  await assert.rejects(api("getFile",{}));
});
