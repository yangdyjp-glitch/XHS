import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSharedNote } from '../server/_core/short-link.ts';
import { parseXhsMetadata, coveredSnapshotDays, computeXhsSnapshot, syncMetadata, syncPlan, syncTitle } from '../shared/xhsSync.ts';
import { syncIssue } from '../shared/syncIssue.ts';

const note = 'a'.repeat(24);
const short = 'http://xhslink.com/o/Demo_1';
test('legacy short links resolve one official redirect without persisting or requesting its target',async()=>{
  let calls=0;
  const request=async (url,options)=>{
    calls++;
    assert.equal(url,short.replace('http:', 'https:'));
    assert.equal(options.redirect,'manual');
    assert.equal(options.credentials,'omit');
    return new Response(null,{status:302,headers:{location:'https://www.xiaohongshu.com/discovery/item/'+note+'?xsec_token=example'}});
  };
  assert.equal(await resolveSharedNote(short+'?a=ignored',request), note);
  assert.equal(await resolveSharedNote('https://www.rednote.com/explore/'+note,request),note);
  for(const unsupported of ['http://xhslink.com.fake/o/Demo_1','https://xhslink.com:8000/o/Demo_1','https://other.test/o/Demo_1','https://xhslink.com/bad/Demo_1']) {
    assert.equal(await resolveSharedNote(unsupported,request),null);
  }
  assert.equal(calls,1);
  assert.equal(await resolveSharedNote(short,async()=>new Response(null,{status:302,headers:{location:'https://example.org/explore/'+note}})),null);
});
test('legacy failures have distinct, actionable and safe explanations',()=>{
  assert.match(syncIssue('noteId is required',note).action,/已补齐/);
  for(const [input,category] of [['noteId is required','link'],['无法从帖子链接识别 24 位笔记 ID','link'],
    ['小红书创作者后台没有返回这篇笔记的数据。','empty'], ['EMPTY_RESULT','empty'],
    ['未识别到帖子标题或发布时间，请确认当前 Chrome 登录了对应账号','metadata'],
    ['[{"origin":"string","code":"too_big","maximum":200,"path":["title"]}]','title'],
    ['该笔记已登记，请核对重复链接','duplicate'],['请先登录','auth'],['SECURITY_BLOCK','restricted'],['CAPTCHA','restricted'],['Failed to fetch','network']]){
    const issue=syncIssue(input+' https://example.com/?private=1');
    assert.equal(issue.key,category);assert.ok(issue.action);
    assert.ok(!issue.message.includes('private'));
    assert.equal(syncIssue(issue.reason).key,category);
  }
});
test('normalize creator dates, keep known metadata, never manufacture empty metrics',()=>{
  const read=value=>parseXhsMetadata([{metric:'发布时间',value}]).publishedAt;
  for(const value of ['2026年1月2日 8:05:06','2026/1/2 8:05:06','2026-01-02T00:05:06Z',1767312306,1767312306000]){
    assert.equal(read(value),'2026-01-02T00:05:06.000Z');
  }
  assert.equal(read('2026-02-31'),null);
  const post={finalTitle:'历史标题',publishedAt:read('2026-01-02')};
  assert.throws(()=>syncMetadata([],post),/未返回笔记数据/);
  assert.throws(()=>syncMetadata([{metric:'发布时间',value:'2026-1-2'}],{...post,finalTitle:'待同步'}),/标题或发布时间/);
  assert.equal(syncMetadata([{metric:'笔记标题',value:'新标题'}],post).publishedAt,post.publishedAt);
  assert.equal(syncMetadata([{metric:'笔记标题',value:'新标题'}],post).usable,false);
  const result=syncMetadata([{metric:'阅读量',value:0},{metric:'观看数',value:0},{metric:'曝光数',value:0}],post);
  assert.equal(result.usable,true);
  assert.equal(result.title,post.finalTitle);
  assert.equal(syncTitle('日'.repeat(199)+'😀多余'), '日'.repeat(199)+'😀');
  assert.ok(syncPlan({...post,syncStatus:'failed',coverImage:'preview'},[1,3,7,14,30]).pending);
});
test('only complete, dated trends and matching-age totals can fill snapshots',()=>{
  const published='2026-01-01T16:30:00Z';
  const metrics=['曝光数','观看数','点赞数','收藏数','评论数','分享数'];
  const series=metrics.map((m,i)=>({metric:'按天/'+m,extra:'2026-01-02='+(5-i)+' | 2026-01-03=0'}));
  assert.deepEqual(coveredSnapshotDays(series,published,[1,2,7]),[1,2]);
  assert.equal(computeXhsSnapshot(series,published,2).view,4);
  assert.deepEqual(coveredSnapshotDays(series.slice(0,5),published,[1]),[]);
  series[1].extra='2026-01-02=-- | 2026-01-03=1';
  assert.deepEqual(coveredSnapshotDays(series,published,[1,7]),[]);
  const now=new Date('2026-01-08T17:00:00Z');
  const totals=metrics.map(metric=>({metric,value:0}));
  assert.deepEqual(coveredSnapshotDays(totals,published,[1,7,14],now),[7]);
  assert.deepEqual(coveredSnapshotDays(totals.slice(0,5),published,[1,7,14],now),[]);
  assert.ok(syncPlan({publishedAt:published,coverImage:'ok',syncStatus:'partial'},[1,7,14],now).pending);
});
