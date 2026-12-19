import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import { taipeiDateKey, addCalendarDays } from "../app/daily-task-logic.ts";
import { childStarTotal, calculateChildStarBalance } from "../app/star-balance.ts";
import { mergeJournalRows } from "../app/journal-patch.ts";
import { sha256Hex } from "../app/security-logic.ts";
import { redeemReward, editEntry } from "../app/journal-operations.ts";

const route = new URL("../app/api/state/route.ts",import.meta.url);
const js = ts.transpileModule(readFileSync(route,"utf8"),{compilerOptions:{
  module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022,
}}).outputText;
const localRequire=createRequire(route);
const now=new Date().toISOString();
const day=taipeiDateKey();
function seed() {
  return {
    children:[{id:"a",name:"安"},{id:"b",name:"樂"}],
    entries:[
      {id:"a1",childId:"a",amount:8,type:"star",title:"閱讀",date:day,status:"completed"},
      {id:"a2",childId:"a",amount:3,type:"star",title:"收書包",date:day,status:"pending"},
      {id:"b1",childId:"b",amount:2,type:"star",title:"閱讀",date:day,status:"completed"},
    ],
    redemptions:[
      {id:"r1",childId:"a",cost:7,reward:"公園",source:"star",status:"pending"},
      {id:"r2",childId:"a",cost:7,reward:"公園",source:"star",status:"pending"},
      {id:"r3",childId:"b",cost:0,reward:"餅乾",source:"special",status:"pending"},
      {id:"r4",childId:"b",cost:0,reward:"餅乾",source:"special",status:"pending"},
    ],
    rewards:[{id:"park",name:"公園",cost:7}],
    specialRewards:[{id:"cookie",name:"餅乾",stock:1,cost:0}],
    dailyTasks:[{id:"d",title:"刷牙",icon:"🪥",enabled:true,rewardStars:2,applicableChildIds:["a","b"],weekdays:[0,1,2,3,4,5,6],scheduleStart:day,createdAt:now,updatedAt:now}],
    dailyTaskRecords:[{id:"t",definitionId:"d",childId:"b",titleSnapshot:"刷牙",rewardStarsSnapshot:2,iconSnapshot:"🪥",date:day,status:"pending_approval",createdAt:now,updatedAt:now}],
    dailyTaskSettings:{},templates:[],rewardIconLibrary:[],securityAnswerHash:"private-answer",
  };
}

// Run the production GET/POST handlers with in-memory SQLite, never a remote binding.
function fixture(t,state=seed()){
  const sqlite=new DatabaseSync(":memory:");
  t.after(()=>sqlite.close());
  sqlite.exec("CREATE TABLE family_state(family_id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER)");
  sqlite.prepare("INSERT INTO family_state VALUES(?,?,?)").run("home",JSON.stringify(state),1);
  const sql=[];
  const DB={prepare(query){sql.push(query);const stmt=sqlite.prepare(query);return {bind(...args){
    return {async first(){return stmt.get(...args)??null},async run(){return {meta:stmt.run(...args)}}};
  }}}};
  class AccessError extends Error{constructor(message,status){super(message);this.status=status}}
  const user={user:{id:"user"},familyId:"home",role:"owner",boundChildId:null,childAccountMode:null};
  const permissions=[{childId:"a",canView:true,canOperate:true}];
  const mocks={
    "cloudflare:workers":{env:{DB}},
    "../../family-access":{
      requireFamilyMembership:async()=>user, getMemberChildPermissions:async()=>permissions,
      assertChildPermission:async(family,id)=>{if(family.role==="child"&&!permissions.some(p=>p.childId===id&&p.canOperate))throw new AccessError("無操作權限",403)},
      FamilyAccessError:AccessError, familyAccessErrorResponse:e=>Response.json({error:e.message},{status:e.status}),
    },
    "../../operations-telemetry":{recordFamilyStateDiff:async()=>{},recordOperationalEvent:async()=>{},recordOperationalError:async()=>{},requestTraceId:()=>"test"},
  };
  const api={};
  new Function("require","exports",js)(id=>mocks[id]??localRequire(id+".ts"),api);
  const url="https://example.test/api/state";
  return {sql,user,permissions,
    get:tag=>api.GET(new Request(url,{headers:tag?{"If-None-Match":tag}:{}})),
    post:async body=>{const response=await api.POST(new Request(url,{method:"POST",body:JSON.stringify(body)}));
      return {status:response.status,...await response.json()}},
    read:()=>JSON.parse(sqlite.prepare("SELECT data FROM family_state").get().data)
  };
}
const choose=(kind,id,childId="a")=>({kind,id,childId});
const add={id:"new",childId:"a",type:"star",title:"主動閱讀",amount:4};
const red={id:"new-r",childId:"a",reward:"公園",rewardId:"park",cost:7,status:"pending",source:"star"};

test("read repair preserves historical snapshots and fast rechecks load only the revision", async t=>{
  const state=seed(), yesterday=addCalendarDays(day,-1);
  state.dailyTaskRecords.push({...state.dailyTaskRecords[0],id:"y",date:yesterday,status:"completed",titleSnapshot:"原本名稱"});
  const f=fixture(t,state), first=await f.get(), payload=await first.json();
  assert.equal(payload.state.dailyTaskRecords.find(r=>r.id==="y").titleSnapshot,"原本名稱");
  assert.equal(payload.state.dailyTaskRecords.filter(r=>r.date===day).length,2);
  assert.equal(payload.state.preparedDateV1,undefined);
  assert.equal(payload.state.securityAnswerHash,undefined);
  f.sql.length=0;
  assert.equal((await f.get(first.headers.get("etag"))).status,304);
  assert.deepEqual(f.sql,["SELECT updated_at FROM family_state WHERE family_id = ?"]);
  f.user.role="child";
  const scoped=await f.get(first.headers.get("etag"));
  assert.equal(scoped.status,200);
  assert.deepEqual((await scoped.json()).state.children.map(c=>c.id),["a"]);
  f.permissions[0].canOperate=false;
  assert.equal((await f.get(scoped.headers.get("etag"))).status,200);
});
test("mixed approvals across children commit once and stale resubmission cannot duplicate stars", async t=>{
  const f=fixture(t), {revision}=await (await f.get()).json();
  const body={action:"approve_pending",expectedRevision:revision,items:[choose("entry","a2"),choose("redemption","r1"),choose("task","t","b"),choose("redemption","r3","b")]};
  const response=await f.post(body);
  assert.equal(response.status,200,response.error);
  assert.deepEqual(response.state.children.map(c=>c.stars),[4,4]);
  assert.equal(response.state.specialRewards[0].stock,0);
  assert.equal((await f.post(body)).status,409);
  assert.equal(f.read().entries.filter(row=>row.sourceId==="t").length,1);
});
test("insufficient balance, stock, mismatched child or repeated IDs roll back the entire selection", async t=>{
  const f=fixture(t), {revision}=await (await f.get()).json(), before=f.read();
  for(const items of [
    [choose("entry","a2"),choose("redemption","r1"),choose("redemption","r2")],
    [choose("task","t","b"),choose("redemption","r3","b"),choose("redemption","r4","b")],
    [choose("entry","a2","b")], [choose("entry","a2"),choose("entry","a2")],[],
  ]){
    assert.equal((await f.post({action:"approve_pending",items,expectedRevision:revision})).status,409);
    assert.deepEqual(f.read(),before);
  }
});
test("two devices add different entries concurrently, retries stay idempotent",async t=>{
  const f=fixture(t);await f.get();
  const results=await Promise.all(["x","y"].map(id=>f.post({action:"add_entry",record:{...add,id}})));
  assert.ok(results.every(r=>r.status===200));
  await f.post({action:"add_entry",record:{...add,id:"x"}});
  assert.equal(f.read().children[0].stars,16);
  assert.equal(f.read().entries.filter(e=>e.id==="x").length,1);
});
test("two confirmations of one request charge once, and hide credentials",async t=>{
  const f=fixture(t);await f.get();
  const body={action:"confirm_redemption",recordId:"r1",childId:"a"};
  for(const result of await Promise.all([f.post(body),f.post(body)])){
    assert.equal(result.status,200,result.error);
    assert.equal(result.state.children[0].stars,1);
    assert.equal(result.state.securityAnswerHash,undefined);
    assert.equal(result.state.preparedDateV1,undefined);
  }
  assert.equal((await f.post({...body,recordId:"r2"})).status,409);
});
test("direct redemption uses current server price and validates availability after a race",async t=>{
  const f=fixture(t);await f.get();
  assert.equal((await f.post({action:"redeem_now",record:{...red,cost:1}})).status,409);
  const results=await Promise.all(["one","two"].map(id=>f.post({action:"redeem_now",record:{...red,id}})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.read().children[0].stars,1);
});
test("child cannot submit privileged actions or inject a discounted snapshot",async t=>{
  const f=fixture(t);f.user.role="child";
  for(const action of ["redeem_now","approve_pending","add_entry","remove_entry","confirm_redemption"]){
    assert.equal((await f.post({action,record:red})).status,403);
  }
  assert.equal((await f.post({action:"child_redemption",record:{...red,childId:"b"}})).status,403);
  const result=await f.post({action:"child_redemption",record:{...red,totalCost:0,quantity:32}});
  assert.equal(result.status,200,result.error);
  assert.equal(result.state.redemptions[0].totalCost,undefined);
  assert.equal(result.state.redemptions[0].cost,7);
  assert.equal(result.state.children.length,1);
});
test("parent credentials required on deltas and single confirmations",async t=>{
  const state=seed();state.passwordHash=await sha256Hex("local-test");
  const f=fixture(t,state);
  for (const action of ["add_entry","redeem_now","approve_pending","remove_entry","confirm_redemption"]) {
    assert.equal((await f.post({action,password:"wrong",record:add,recordId:"r1",childId:"a"})).status,403);
  }
});
test("special stock removal cannot discard already delivered quantities",()=>{
  const state=seed(), gift={...add,type:"special",title:"畫畫",amount:1};
  editEntry(state,gift,false,now);
  redeemReward(state,{...red,source:"special",cost:0,reward:"畫畫",rewardId:undefined},true,now);
  assert.throws(()=>editEntry(state,gift,true,now),/庫存不足/);
  assert.throws(()=>editEntry(state,{...add,id:"bad",amount:0},false,now),/正整數/);
  assert.throws(()=>editEntry(state,{...add,id:"future",occurredAt:"2100-01-01T00:00:00Z"},false,now),/時間/);
});
test("fast balances agree with the full audit trail on large mixed histories",()=>{
  const rows=Array.from({length:5000},(_,i)=>({...add,id:String(i),type:i%3?"star":"deduct",amount:i%7,status:i%11?"completed":"revoked",deleted:i%17===0}));
  const redemptions=[{...red,status:"completed",quantity:2,costSnapshot:6}];
  assert.equal(childStarTotal(rows,redemptions,"a"),calculateChildStarBalance(rows,redemptions,"a").total);
});

test("small responses merge without disturbing existing order, and an intervening write forces full sync",async t=>{
  const f=fixture(t);
  const {state,revision}=await (await f.get()).json();
  const added=await f.post({action:"add_entry",record:add,patchFrom:revision});
  assert.ok(added.patch);
  assert.equal(added.state,undefined);
  assert.equal(added.patch.entries.length,1);
  assert.equal(added.patch.from,revision);
  assert.deepEqual(mergeJournalRows(state.entries,added.patch.entries),f.read().entries);
  const approved=await f.post({action:"approve_pending",expectedRevision:added.revision,patchFrom:added.revision,items:[choose("entry","a2"),choose("task","t","b"),choose("redemption","r3","b")]});
  assert.deepEqual(mergeJournalRows(state.redemptions,approved.patch.redemptions),f.read().redemptions);
  assert.deepEqual(mergeJournalRows(state.dailyTaskRecords,approved.patch.dailyTaskRecords),f.read().dailyTaskRecords);
  const saved=f.read();
  const removed=await f.post({action:"remove_entry",expectedRevision:approved.revision,patchFrom:approved.revision,record:add});
  assert.deepEqual(mergeJournalRows(saved.entries,removed.patch.entries,removed.patch.removedEntryId),f.read().entries);
  const stale=await f.post({action:"add_entry",record:{...add,id:"later"},patchFrom:revision});
  assert.ok(stale.state);
  assert.equal(stale.patch,undefined);
  assert.deepEqual(stale.state.entries,f.read().entries);
});
