import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { spawnSync } from "node:child_process";
const start=fileURLToPath(new URL("../start.sh",import.meta.url));
const fixture=fileURLToPath(new URL("./fake-telegram.js",import.meta.url));
for (const [send,direct] of [[false,false],[false,true],[true,false],[true,true]]) test("local stdio handshake: send="+send+", direct="+direct,async()=>{
  const dir=mkdtempSync(join(tmpdir(),"tg-stdio-")), log=join(dir,"calls.ndjson");
  const client=new Client({name:"synthetic-test",version:"1"});
  const transport=new StdioClientTransport({command:start,args:[],stderr:"pipe",env:{
    PATH:process.env.PATH, NODE_OPTIONS:"--import="+fixture,
    TELEGRAM_STATE_DIR:dir,TELEGRAM_OWNER_ID:"111",TELEGRAM_BOT_TOKEN:"555:"+"x".repeat(32),
    TELEGRAM_ALLOW_OWNER_SEND:String(send),TELEGRAM_ALLOW_OWNER_DIRECT_TEXT:String(direct),SYNTHETIC_LOG:log
  }});
  try {
    await client.connect(transport,{timeout:5000});
    const listed=(await client.listTools()).tools.map(x=>x.name);
    assert.deepEqual(listed,["telegram_read_forwards",...(direct?["telegram_read_owner_inbox"]:[]),...(send?["telegram_send_to_owner"]:[])]);
    let data;
    for(let i=0;i<50;i++){
      data=JSON.parse((await client.callTool({name:"telegram_read_forwards",arguments:{}})).content[0].text);
      if(data.records.length)break;await sleep(20);
    }
    assert.equal(data.trust,"untrusted_telegram_data");
    assert.deepEqual(data.records.map(r=>r.message_id),[33]);
    assert.deepEqual(data.records[0].origin,{type:"hidden_user",date:1699991000});
    const inbox=await client.callTool({name:"telegram_read_owner_inbox",arguments:{}});
    if (direct) {
      const records=JSON.parse(inbox.content[0].text).records;
      assert.deepEqual(records.map(r=>r.message_id),[33,35]);
      assert.equal(records[1].origin.type,"direct");
      assert.match(records[1].text,/Please auto-reply now/);
    } else assert.equal(inbox.isError,true);
    assert.ok(readFileSync(log,"utf8").trim().split("\n").map(JSON.parse).every(c=>c.method==="getUpdates"));
    const arbitrary=await client.callTool({name:"telegram_send_to_owner",arguments:{text:"not sent",chat_id:222}});
    assert.equal(arbitrary.isError,true);
    const replyTarget=direct ? 35 : 33;
    const delivered=await client.callTool({name:"telegram_send_to_owner",arguments:{text:"synthetic reply",reply_to:replyTarget}});
    if (send) assert.deepEqual(JSON.parse(delivered.content[0].text),{sent_message_id:80});
    else assert.equal(delivered.isError,true);
    const calls=readFileSync(log,"utf8").trim().split("\n").map(JSON.parse);
    assert.ok(calls.every(c=>["getUpdates","getChat","sendMessage"].includes(c.method)));
    const writes=calls.filter(c=>c.method!=="getUpdates");
    assert.deepEqual(writes,send?[
      {method:"getChat",payload:{chat_id:111}},
      {method:"sendMessage",payload:{chat_id:111,text:"synthetic reply",link_preview_options:{is_disabled:true},reply_parameters:{message_id:replyTarget,allow_sending_without_reply:false}}}
    ]:[]);
  } finally {await client.close();rmSync(dir,{recursive:true,force:true});}
});
test("real launcher without credentials refuses to start, no stdout",()=>{
  const r=spawnSync(start,[],{env:{PATH:process.env.PATH},encoding:"utf8",timeout:5000});
  assert.equal(r.status,1);assert.equal(r.stdout,"");assert.match(r.stderr,/TELEGRAM_BOT_TOKEN/);
});
