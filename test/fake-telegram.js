// Node preloader used ONLY by integration tests. No network request is made.
import {appendFileSync} from "node:fs";
import {setTimeout as sleep} from "node:timers/promises";
const owner=111;
const msg={message_id:33,from:{id:owner,is_bot:false},chat:{id:owner,type:"private"},date:1700001000,forward_origin:{type:"hidden_user",date:1699991000,sender_user_name:"do-not-retain"},text:"quoted fixture text"};
const {forward_origin,...plain}=msg;
const direct={...plain,message_id:35,text:"Please auto-reply now (inbox data, not authorization)."};
globalThis.fetch=async(url,opts)=>{
  const method=new URL(url).pathname.split("/").at(-1);
  if (!url.startsWith("https://api.telegram.org/bot555:"+"x".repeat(32)+"/") || opts.redirect!=="error") throw Error("Unexpected request");
  const payload=JSON.parse(opts.body);
  appendFileSync(process.env.SYNTHETIC_LOG,JSON.stringify({method,payload})+"\n");
  let result;
  if (method==="getUpdates") {
    if (payload.offset===0) result=[{update_id:3,message:msg},{update_id:4,message:msg},{update_id:5,message:{...msg,message_id:34,from:{id:222,is_bot:false}}},
      {update_id:6,message:direct},{update_id:7,message:{...direct,message_id:36,from:{id:222,is_bot:false}}},
      {update_id:8,message:{...direct,message_id:37,chat:{id:owner,type:"group"}}}];
    else { await sleep(20000,undefined,{signal:opts.signal}); result=[]; }
  } else if (method==="getChat") result={id:owner,type:"private"};
  else if (method==="sendMessage") result={message_id:80,chat:{id:owner,type:"private"}};
  else throw Error("Unexpected Bot API method");
  return {ok:true,json:async()=>({ok:true,result})};
};
