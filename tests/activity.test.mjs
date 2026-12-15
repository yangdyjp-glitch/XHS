import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

// Run after a local drizzle-kit push. Never use the configured application DB.
const url = process.env.TEST_ACTIVITY_DATABASE_URL;
test("manager receives each business change once, including overwritten data and deleted posts", {skip:!url}, async t => {
  const target = new URL(url);
  assert.equal(target.hostname,"127.0.0.1");
  assert.equal(target.pathname,"/compass_activity_test");
  process.env.DATABASE_URL = url;
  const {db} = await import("../server/db.ts");
  t.after(() => db.$client.end());
  const {users,topics,notes,metricSnapshots,reviews} = await import("../drizzle/schema.ts");
  const {ensureActivityTable,record} = await import("../server/_core/activity.ts");
  const {managementEvents} = await import("../server/_core/overview.ts");
  await ensureActivityTable();
  const key=randomBytes(12).toString("hex");
  const [user]=await db.insert(users).values({name:key,email:key+"@example.test",role:"leader",
    mustChangePassword:false,passwordHash:"invalid"}).returning();
  const caller=async name=>(await import("../server/routers/"+name+".router.ts"))[name+"Router"].createCaller({user});
  const [account,note,metric,topic,comment,event,column,review]=await Promise.all(
    ["account","note","metric","topic","comment","event","column","review"].map(caller));
  const start=new Date(Date.now()-1000).toISOString();
  const read=async(startAt=start,end=new Date(Date.now()+2000).toISOString())=>{
    const result=await managementEvents({start:startAt,end});
    assert.equal(result.partial,false);
    return result.events.filter(row=>row.who===key);
  };
  const {id:accountId}=await account.create({accountName:"演示账号",layer:"closer",ownerId:user.id});
  await account.update({id:accountId,accountName:"演示账号"});
  const urls=["https://www.xiaohongshu.com/explore/"+key+"?secret=fixture"];
  const registered=await note.registerLinks({accountId,urls});
  const id=registered.results[0].noteId;
  assert.ok(id);
  assert.equal((await note.registerLinks({accountId,urls})).createdCount,0);
  const values={impression:55,view:12,likeCount:2,collect:1,commentCount:0,shareCount:0};
  const sync={id,title:"测试标题",publishedAt:"2024-01-01T00:00:00.000Z",
    snapshots:[1,7].map(daysSincePublish=>({...values,daysSincePublish}))};
  assert.equal((await note.applySync(sync)).savedSnapshots,2);
  const synced=await read();
  assert.deepEqual(synced.map(r=>r.k).sort(),["operation","post","sync"]);
  assert.match(synced.find(r=>r.k==="sync").info,/2 份快照/);
  await note.markSyncError({id,message:"401 secret=fixture"});
  assert.equal((await read()).filter(r=>r.k==="fail").length,1);
  await note.applySync({...sync,warning:"secret=fixture",snapshots:[{...values,daysSincePublish:14}]});
  const manual={...values,noteId:id,daysSincePublish:1,view:19,notes:"secret=fixture"};
  assert.equal((await metric.upsert(manual)).updated,true);
  await metric.upsert(manual);
  await note.update({id,finalTitle:"新标题"});
  await note.update({id,finalTitle:"新标题"});
  await note.update({id,status:"hidden"});
  await note.update({id,status:"live"});
  await assert.rejects(db.transaction(async tx=>{
    await record(tx,user.id,"应回滚",{kind:"edit",subject:"未保存",entityId:id});
    throw new Error("rollback");
  }),/rollback/);
  const before=await read();
  assert.equal(before.filter(r=>r.k==="fail").length,2);
  assert.equal(before.filter(r=>r.k==="sync").length,1);
  assert.equal(before.filter(r=>r.action==="修改帖子指标").length,1);
  assert.equal(before.filter(r=>r.action==="修改帖子").length,1);
  assert.equal(before.filter(r=>r.action==="应回滚").length,0);
  await note.delete({id});
  const after=(await read()).filter(r=>r.change==="postChange");
  assert.equal(after.length,9);
  assert.equal(after.filter(r=>r.k==="post").length,1);
  assert.ok(after.some(r=>r.action==="删除帖子"&&r.subject==="新标题"));
  assert.ok(after.some(r=>r.k==="fail"&&r.info.includes("登录")));
  const [draft]=await db.insert(topics).values({accountId,title:"测试选题",creatorId:user.id,topicType:"演示"}).returning();
  const targetTopic={id:draft.id};
  await topic.update({...targetTopic,title:"新版选题",keywords:["测试"]});
  await topic.update({...targetTopic,title:"新版选题",keywords:["测试"]});
  await comment.create({topicId:draft.id,content:"secret=fixture"});
  await topic.delete(targetTopic);
  await topic.restore(targetTopic);
  await topic.permanentDelete(targetTopic);
  const col=await column.create({name:"栏目",accountId});
  await column.update({id:col.id,name:"栏目二"});
  await column.update({id:col.id,name:"栏目二"});
  const item=await event.create({title:"活动",eventDate:"2025-12-01",category:"custom"});
  await event.delete({id:item.id});
  const [report]=await db.insert(reviews).values({reviewType:"weekly",scope:"account",accountId,
    periodStart:"2025-12-01",periodEnd:"2025-12-07",summaryJson:{}}).returning();
  await review.delete({id:report.id});
  const events=await read();
  assert.equal(events.filter(r=>r.change==="operationChange").length,11);
  assert.equal(new Set(events.map(r=>r.id)).size,events.length);
  assert.ok(events.every(r=>r.alert&&r.change));
  assert.doesNotMatch(JSON.stringify(events),/secret=fixture|xiaohongshu/);
  const at=events.find(r=>r.action==="删除帖子").at.toISOString();
  assert.ok(!(await read(start,at)).some(r=>r.action==="删除帖子"));
  assert.ok((await read(at)).some(r=>r.action==="删除帖子"));
  const legacyTime=new Date();
  const [legacy]=await db.insert(notes).values({registeredBy:user.id,accountId,finalTitle:"旧数据",createdAt:legacyTime,
    xhsNoteUrl:urls[0],syncStatus:"synced",lastSyncedAt:new Date()}).returning();
  await db.insert(metricSnapshots).values([1,7].map(daysSincePublish=>({...values,daysSincePublish,
    recordedBy:user.id,noteId:legacy.id,createdAt:legacyTime,snapshotDate:"2025-01-01",notes:"auto-fetch via platform"})));
  const old=(await read()).filter(r=>r.unique===legacy.id);
  assert.deepEqual(old.map(r=>r.k).sort(),["post","sync"]);
  const [manualPost]=await db.insert(notes).values({registeredBy:user.id,accountId,finalTitle:"补录",
    xhsNoteUrl:urls[0],publishedAt:new Date(sync.publishedAt),createdAt:legacyTime}).returning();
  const extra={...manual,noteId:manualPost.id};
  const results=await Promise.all([metric.upsert(extra),metric.upsert(extra)]);
  assert.equal(results[0].id,results[1].id);
  assert.equal((await read()).filter(r=>r.unique===manualPost.id&&r.k==="snapshot").length,1);
});
