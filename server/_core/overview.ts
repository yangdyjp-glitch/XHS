import { syncIssue } from '../../shared/syncIssue.js';
import { and, desc, eq, gte, isNull, lt, or } from 'drizzle-orm';
import { db } from '../db.js';
import { accounts, compassActivity, metricSnapshots, notes, topics, users } from '../../drizzle/schema.js';

const missing = {reason:'部分资料或指标待补',action:'核对帖子管理中标出的缺项，使用对应的创作账号重试。'};

export async function managementEvents({start,end}:{start:string;end:string}) {
  const from=new Date(start), until=new Date(end);
  const live=and(eq(accounts.status,'active'),eq(notes.status,'live'),isNull(topics.deletedAt));
  const base={noteId:notes.id,subject:notes.finalTitle,account:accounts.accountName};
  const [posts,snapshots,topicsAdded,changes]=await Promise.all([
    db.select({...base,externalNoteId:notes.externalNoteId,created:notes.createdAt,published:notes.publishedAt,who:users.name,last:notes.lastSyncedAt,status:notes.syncStatus,error:notes.syncError})
      .from(notes).innerJoin(accounts,eq(notes.accountId,accounts.id)).leftJoin(users,eq(notes.registeredBy,users.id))
      .leftJoin(topics,eq(notes.topicId,topics.id)).where(and(live,or(
        and(gte(notes.createdAt,from),lt(notes.createdAt,until)),
        and(gte(notes.lastSyncedAt,from),lt(notes.lastSyncedAt,until))
      ))).orderBy(desc(notes.createdAt)).limit(3001),
    db.select({...base,id:metricSnapshots.id,at:metricSnapshots.createdAt,who:users.name,
      days:metricSnapshots.daysSincePublish,auto:eq(metricSnapshots.notes,'auto-fetch via platform').mapWith(Boolean)})
      .from(metricSnapshots).innerJoin(notes,eq(metricSnapshots.noteId,notes.id)).innerJoin(accounts,eq(notes.accountId,accounts.id))
      .leftJoin(topics,eq(notes.topicId,topics.id)).leftJoin(users,eq(metricSnapshots.recordedBy,users.id))
      .where(and(live,gte(metricSnapshots.createdAt,from),lt(metricSnapshots.createdAt,until))).orderBy(desc(metricSnapshots.createdAt)).limit(3001),
    db.select({id:topics.id,subject:topics.title,account:accounts.accountName,at:topics.createdAt,who:users.name})
      .from(topics).innerJoin(accounts,eq(topics.accountId,accounts.id)).leftJoin(users,eq(topics.creatorId,users.id))
      .where(and(eq(accounts.status,'active'),isNull(topics.deletedAt),gte(topics.createdAt,from),lt(topics.createdAt,until)))
      .orderBy(desc(topics.createdAt)).limit(3001),
    db.select({entry:compassActivity,who:users.name,account:accounts.accountName})
      .from(compassActivity).leftJoin(users,eq(compassActivity.actorId,users.id))
      .leftJoin(accounts,eq(compassActivity.accountId,accounts.id))
      .where(and(gte(compassActivity.createdAt,from),lt(compassActivity.createdAt,until)))
      .orderBy(desc(compassActivity.createdAt),desc(compassActivity.id)).limit(3001),
  ]);
  const events:Record<string,unknown>[]=[];
  const date=(d:Date)=>new Date(d.getTime()+32400000).toISOString().slice(0,10);
  // Existing rows provide the current title and publication date. The journal
  // preserves the registration even if the post has since been removed.
  const visible=new Map(posts.map(r=>[r.noteId,r]));
  const recordedSnapshots=new Set<number>();
  const recordedSyncs=new Set<string>();
  for(const {entry:r,who,account} of changes) {
    const post=visible.get(r.entityId);
    if(r.kind==='post' && post && post.created>=from && post.created<until)continue;
    const auto=r.kind==='sync'||r.kind==='partial'||r.kind==='failed';
    if(auto)recordedSyncs.add(r.entityId+':'+r.createdAt.getTime());
    for(const id of r.snapshotIds||[])recordedSnapshots.add(id);
    const issue=r.kind==='partial'?missing:r.kind==='failed'?syncIssue(r.info,post?.externalNoteId):null;
    const k=issue?'fail':r.kind;
    const info=[account,issue?.reason||r.info].filter(Boolean).join(' · ')||r.action;
    events.push({id:'activity:'+r.id,k,at:r.createdAt,auto,action:r.action,who:who||'未记录',
      account,subject:r.subject,info,...(r.kind==='operation'?{}:{unique:r.entityId}),
      fields:[...(account?[['运营账号',account]]:[]),
        ...(issue?[['失败原因',issue.reason],['处理建议',issue.action]]:r.info?[['操作内容',r.info]]:[])],
      ...(issue?{alert:[r.kind==='partial'?'帖子部分同步':'帖子同步失败',r.subject],note:issue.action}:{})});
  }
  // Older auto snapshots shared one transaction timestamp. A single run may
  // have filled multiple days. Never merge a later edit or a different post.
  const legacyRuns=new Map<string,number[]>();
  const latest=new Map<number,Date>();
  for(const r of snapshots){
    if(recordedSnapshots.has(r.id))continue;
    const key=r.noteId+':'+r.at.getTime();
    if(r.auto){
      const days=legacyRuns.get(key)||[];
      days.push(r.days);
      legacyRuns.set(key,days);
    }
  }
  for(const r of snapshots){
    if(recordedSnapshots.has(r.id))continue;
    const key=r.noteId+':'+r.at.getTime();
    const days=r.auto?legacyRuns.get(key):[r.days];
    if(!days)continue;
    if(r.auto)legacyRuns.delete(key);
    if(r.auto&&!latest.has(r.noteId))latest.set(r.noteId,r.at);
    const post=visible.get(r.noteId);
    if(r.auto&&post?.status==='partial'&&post.last&&latest.get(r.noteId)===r.at&&
      Math.abs(+post.last- +r.at)<60000&&!recordedSyncs.has(r.noteId+':'+post.last.getTime()))continue;
    events.push({id:'snapshot:'+r.id,unique:r.noteId,k:r.auto?'sync':'snapshot',at:r.at,
      who:r.who||'未记录',auto:!!r.auto,action:r.auto?'同步帖子数据':'登记帖子数据',
      subject:r.subject,account:r.account,info:r.account+' · 第 '+days.sort((a,b)=>a-b).join('、')+' 天快照',
      fields:[['运营账号',r.account],['采集方式',r.auto?'平台采集':'手动登记']]});
  }
  for(const r of posts){
    const common={unique:r.noteId,account:r.account,subject:r.subject==='待同步'?'帖子 #'+r.noteId:r.subject};
    if(r.created>=from&&r.created<until){
      const published=r.published?date(r.published):'待同步';
      events.push({...common,id:'post:'+r.noteId,at:r.created,k:'post',who:r.who||'未记录',action:'登记帖子',
        info:r.account+' · '+(r.published?published+' 发布':'发布时间待同步'),
        fields:[['运营账号',r.account],['发布日期',published],['登记日期',date(r.created)]]});
    }
    if(!r.last||r.last<from||r.last>=until)continue;
    if(recordedSyncs.has(r.noteId+':'+r.last.getTime()))continue;
    // A single synchronization can also create several dated snapshots.
    const snapshot=latest.get(r.noteId);
    const partial=r.status==='partial';
    const failed=r.status==='failed'||partial;
    if(!failed&&(r.status!=='synced'||(snapshot&&Math.abs(+r.last- +snapshot)<60000)))continue;
    const issue=partial
      ? missing
      : failed ? syncIssue(r.error, r.externalNoteId) : null;
    events.push({...common,id:'last:'+r.noteId+':'+r.last.getTime(),at:r.last,k:failed?'fail':'sync',
      action:partial?'部分同步':failed?'同步异常':'同步帖子信息',auto:true,who:'系统',info:r.account+' · '+(issue?.reason??'最近一次同步成功'),
      ...(issue?{alert:[partial?'帖子部分同步':'帖子同步失败',common.subject],note:issue.action,
        fields:[['运营账号',r.account],['失败原因',issue.reason],['处理建议',issue.action]]}:{})});
  }
  for(const r of topicsAdded)events.push({id:'topic:'+r.id,at:r.at,k:'topic',action:'新建选题',subject:r.subject,who:r.who||'未记录',info:r.account});
  for(const event of events){
    event.change=event.k==='topic'||event.k==='operation'?'operationChange':'postChange';
    event.alert??=[event.action+' · '+event.subject,event.info];
  }
  return {events,partial:[posts,snapshots,topicsAdded,changes].some(list=>list.length>3000)};
}
