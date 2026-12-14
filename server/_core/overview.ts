import { syncIssue } from '../../shared/syncIssue.js';
import { and, desc, eq, gte, isNull, lt, or } from 'drizzle-orm';
import { db } from '../db.js';
import { accounts, metricSnapshots, notes, topics, users } from '../../drizzle/schema.js';

export async function managementEvents({start,end}:{start:string;end:string}) {
  const from=new Date(start), until=new Date(end);
  const live=and(eq(accounts.status,'active'),eq(notes.status,'live'),isNull(topics.deletedAt));
  const base={noteId:notes.id,subject:notes.finalTitle,account:accounts.accountName};
  const [posts,snapshots,topicsAdded]=await Promise.all([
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
  ]);
  const events:Record<string,unknown>[]=[];
  const date=(d:Date)=>new Date(d.getTime()+32400000).toISOString().slice(0,10);
  const latest=new Map<number,Date>();
  for(const r of snapshots){
    if(r.auto&&!latest.has(r.noteId))latest.set(r.noteId,r.at);
    events.push({id:'snapshot:'+r.id,unique:r.noteId,k:r.auto?'sync':'snapshot',at:r.at,
      who:r.who||'未记录',auto:!!r.auto,action:r.auto?'同步帖子数据':'登记帖子数据',
      subject:r.subject,account:r.account,info:r.account+' · 第 '+r.days+' 天快照',
      fields:[['运营账号',r.account],['采集方式',r.auto?'平台采集':'手动登记']]});
  }
  for(const r of posts){
    const common={unique:r.noteId,account:r.account,subject:r.subject};
    if(r.created>=from&&r.created<until){
      const published=r.published?date(r.published):'待同步';
      events.push({...common,id:'post:'+r.noteId,at:r.created,k:'post',who:r.who||'未记录',action:'登记帖子',
        info:r.account+' · '+(r.published?published+' 发布':'发布时间待同步'),
        fields:[['运营账号',r.account],['发布日期',published],['登记日期',date(r.created)]]});
    }
    if(!r.last||r.last<from||r.last>=until)continue;
    // A single synchronization can also create several dated snapshots.
    const snapshot=latest.get(r.noteId);
    const partial=r.status==='partial';
    const failed=r.status==='failed'||partial;
    if(!failed&&(r.status!=='synced'||(snapshot&&Math.abs(+r.last- +snapshot)<60000)))continue;
    const issue=partial
      ? {reason:'部分资料或指标待补',action:'核对帖子管理中标出的缺项，使用对应的创作账号重试。'}
      : failed ? syncIssue(r.error, r.externalNoteId) : null;
    events.push({...common,id:'last:'+r.noteId+':'+r.last.getTime(),at:r.last,k:failed?'fail':'sync',
      action:partial?'部分同步':failed?'同步异常':'同步帖子信息',auto:true,who:'系统',info:r.account+' · '+(issue?.reason??'最近一次同步成功'),
      ...(issue?{alert:[partial?'帖子部分同步':'帖子同步失败',r.subject],note:issue.action,
        fields:[['运营账号',r.account],['失败原因',issue.reason],['处理建议',issue.action]]}:{})});
  }
  for(const r of topicsAdded)events.push({id:'topic:'+r.id,at:r.at,k:'topic',action:'新建选题',subject:r.subject,who:r.who||'未记录',info:r.account});
  return {events,partial:[posts,snapshots,topicsAdded].some(list=>list.length>3000)};
}
