const fs=require('node:fs');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const ctx={module:{exports:{}},Date,Map,Set,Number,String,JSON};
vm.runInNewContext(fs.readFileSync('google_apps_script/Code.gs','utf8'),ctx);
assert.equal(ctx.localDay(ctx.postingDate('2026-11-30')),'2026-11-30');
assert.equal(ctx.postingDate('2026-11-30T23:00:00Z').toISOString(),'2026-11-30T23:00:00.000Z');
assert.equal(ctx.postingDate('2099-01-01'),'');
const {validateFeed,indexRows,shortlist,textCell,statusFormula,ready,dailyModel,HEADERS}=ctx.module.exports;
const feed={schema_version:1,generated_at:new Date().toISOString(),source_status:[],jobs:[{id:'a',title:'Engineer',url:'https://example.com',role_score:70,priority:80}]};
validateFeed(feed);
assert.throws(()=>validateFeed({...feed,jobs:[...feed.jobs,...feed.jobs]}),/duplicate/);
const row=Array(35).fill('');row[20]=new Date();row[26]='Verified active';row[27]=new Date();row[31]='Mechanical Design';row[33]=true;row[9]=80;row[0]='Applied';row[3]='Private note';row[15]='a';row[8]='Austin metro';row[16]='Seen in latest search';
assert.equal(indexRows([row]).get('a'),2);
assert.throws(()=>indexRows([row,row]),/Duplicate/);
assert.equal(shortlist([row]).length,0);
row[0]='Not Applied';row[23]='Recommended';assert.equal(shortlist([row]).length,1);
for (const status of ['Applied','Offer','Rejected','Not Interested','Interviewing','Withdrawn']) {
  assert.equal(shortlist([Object.assign([...row], {0: status})]).length, 0);
}
for (const category of ['Stretch','Hold','Closed','Duplicate','Ineligible','']) {
  assert.equal(shortlist([Object.assign([...row], {23: category})]).length, 0);
}
const offerFormula = statusFormula('Offer');
const formulaParts = offerFormula.match(/^=COUNTIF\(Jobs!A(\d+):A,"([^"]+)"\)$/);
const dashboardRows = [['Status'], ['Offer'], ['Applied']];
assert.equal(dashboardRows.slice(Number(formulaParts[1]) - 1).filter(r => r[0] === formulaParts[2]).length, 1);
assert.equal(shortlist(Array.from({length:25}, (_, i) =>
  Object.assign([...row], {4: 'Employer ' + i, 15: 'job-' + i})), 30).length, 5);
row[8]='Deprioritized region';assert.equal(shortlist([row]).length,0);
assert.equal(textCell('=IMPORTXML("https://evil", "//x")')[0],"'");
// Exercise real sync twice with minimal Sheets mocks and a user edit between runs.
function makeSheet(rows){return {rows,getLastRow(){return this.rows.length},getMaxRows(){return 1000},getMaxColumns(){return 35},insertColumnsAfter(){},getSheetId(){return 1},insertRowsAfter(){},getRange(r,c,n=1,m=1){if(typeof r==='string'){const a=r.match(/^([A-Z]+)([0-9]+)$/);c=a[1].charCodeAt(0)-64;r=Number(a[2]);}const sh=this;return {getValues(){return Array.from({length:n},(_,i)=>Array.from({length:m},(_,k)=>sh.rows[r-1+i]?.[c-1+k]??''))},getValue(){return sh.rows[r-1]?.[c-1]??''},setValues(v){v.forEach((row,i)=>{sh.rows[r-1+i]??=[];row.forEach((x,k)=>sh.rows[r-1+i][c-1+k]=x)});return this},setValue(v){sh.rows[r-1]??=[];sh.rows[r-1][c-1]=v;return this},clearContent(){for(let i=0;i<n;i++)for(let k=0;k<m;k++)if(sh.rows[r-1+i])sh.rows[r-1+i][c-1+k]='';return this},setDataValidation(){return this},setNumberFormat(){return this}}}}}
const headers=['Status','Applied date','Follow-up','Notes','Company','Job title','Location','Role fit','Location fit','Priority','Experience','Salary','Flags','Why match','Link','Job ID','Availability','First seen','Last seen','Source'];
const sheets={Jobs:makeSheet([headers]),Settings:makeSheet([[],['Feed URL','https://raw.githubusercontent.com/test/repo/main/data/jobs.json']]),Sources:makeSheet([Array(9).fill('Header')]),'Apply Next':makeSheet([[],[],[]])};
const properties=new Map();ctx.PropertiesService={getDocumentProperties:()=>({setProperty(k,v){properties.set(k,v)},getProperty(k){return properties.get(k)||null}})};
ctx.LockService={getDocumentLock:()=>({waitLock(){},releaseLock(){}})};
ctx.SpreadsheetApp={getActiveSpreadsheet:()=>({getSheetByName:n=>sheets[n],insertSheet(n){return sheets[n]=makeSheet([])},getUrl:()=> 'https://docs.google.com/spreadsheets/d/test/edit'}),newDataValidation:()=>({requireValueInList(){return this},setAllowInvalid(){return this},build(){return {}}})};
feed.jobs[0]={...feed.jobs[0],company:'Employer',location:'Austin, TX',location_fit:'Austin metro',availability:'Seen in latest search',first_seen:feed.generated_at,last_seen:feed.generated_at,source:'test'};
ctx.UrlFetchApp={fetch:()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify(feed)})};
ctx.syncJobs();
assert.equal(sheets.Jobs.rows.length,2);
sheets.Jobs.rows[1][0]='Offer';sheets.Jobs.rows[1][1]='10/25/26';sheets.Jobs.rows[1][2]='11/16/26';sheets.Jobs.rows[1][3]='Private note';sheets.Jobs.rows[1][34]='12/01/26';
const originalFirst=sheets.Jobs.rows[1][17];
feed.jobs[0].first_seen=new Date(Date.now()+1000).toISOString();
feed.jobs[0].title='Updated Engineer';ctx.syncJobs();
assert.equal(sheets.Jobs.rows[1][17],originalFirst);
assert.equal(sheets.Jobs.rows.length,2);
assert.equal(sheets.Jobs.rows[1][0],'Offer');
assert.equal(sheets.Jobs.rows[1][2],'11/16/26');
assert.equal(sheets.Jobs.rows[1][1],'10/25/26');
assert.equal(sheets.Jobs.rows[1][3],'Private note');
assert.equal(sheets.Jobs.rows[1][34],'12/01/26');
assert.ok(sheets.Jobs.rows[1][5].includes('Updated Engineer'));
ctx.UrlFetchApp.fetch=()=>({getResponseCode:()=>503});
assert.throws(()=>ctx.syncJobs(),/HTTP 503/);
assert.equal(sheets.Jobs.rows[1][3],'Private note');
ctx.UrlFetchApp.fetch=()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify({...feed,generated_at:'2000-01-01T00:00:00Z'})});
assert.throws(()=>ctx.syncJobs(),/stale/);
assert.equal(sheets.Jobs.rows[1][3],'Private note');
console.log('Sync tests passed: duplicate guards, shortlist, formula escaping, two refreshes, status/date/notes retention, failed-download preservation.');

// Real view generation, full-range offer formula, refill, stable daily assignments and exclusions.
const now=new Date();
const candidate=(id,company='Employer',priority=80)=>Object.assign([...row],{0:'Not Applied',4:company,8:'Austin metro',9:priority,15:id,23:'Recommended',26:'Verified active',27:now,33:true,34:''});
const candidates=Array.from({length:12},(_,i)=>candidate('id'+i,'Company '+Math.floor(i/2),100-i));
const first=dailyModel(candidates,{}, {now,target:5});
assert.equal(first.daily.length,5);
assert.equal(new Set(first.queue.map(r=>r[15])).size,first.queue.length);
assert.ok(first.queue.every(r=>r[0]==='Not Applied'));
const changed=candidates.map(r=>[...r]);changed[0][0]='Applied';
const next=dailyModel(changed,first,{now,target:5});
assert.equal(next.daily.length,5);assert.ok(!next.ids.includes('id0'));
assert.ok(first.ids.slice(1).every(id=>next.ids.includes(id)));
assert.equal(shortlist([Object.assign(candidate('stale'),{27:new Date(Date.now()-96*3600000)})]).length,0);
assert.equal(shortlist([Object.assign(candidate('closed'),{26:'Confirmed closed'})]).length,0);
assert.equal(shortlist([Object.assign(candidate('unverified'),{26:'Unverified'})]).length,0);
assert.equal(shortlist([Object.assign(candidate('deferred'),{34:new Date(Date.now()+86400000)})]).length,0);
assert.equal(shortlist([Object.assign(candidate('dup'),{30:'Possible repost / duplicate; distinct requisitions retained'})]).length,0);
const prior=Object.assign(candidate('old'),{0:'Applied'}),repost=Object.assign(candidate('new'),{29:'old'});
assert.equal(shortlist([prior,repost]).length,0);
const review=Object.assign(candidate('review'),{23:'Hold',24:'Start timing unverified'});
assert.equal(dailyModel([review],{}, {now}).daily.length,0);
assert.equal(dailyModel([review],{}, {now}).queue.length,1);
assert.ok(dailyModel([review],{}, {now}).reason.length>0);assert.equal(dailyModel([review],{}, {now}).fallback.length,1);
ctx.refreshDashboard(ctx.SpreadsheetApp.getActiveSpreadsheet(),sheets.Jobs.rows.slice(1),first);
assert.equal(sheets['Daily Dashboard'].rows[3][7],statusFormula('Offer'));
assert.ok(sheets['Daily Dashboard'].rows[3][1].includes('Jobs!B2:B'));
assert.equal(HEADERS[34],'Deferred until');
assert.equal(dailyModel([Object.assign(candidate('factory'),{5:'Manufacturing Engineering, Propulsion'})],{},{now}).queue.length,0);
console.log('Daily workflow tests passed: stable assignments, refill, employer caps, duplicate/closed/stale/uncertain/deferred exclusion, status formulas and manual deferral preservation.');

const datedFollowup=Object.assign(candidate('dated'),{0:'Offer',2:new Date(Date.now()-86400000),20:new Date('2026-11-01T12:00:00Z')});
const unknownFollowup=Object.assign(candidate('unknown'),{0:'Interviewing',2:new Date(Date.now()-86400000),20:''});
ctx.refreshDashboard(ctx.SpreadsheetApp.getActiveSpreadsheet(),[datedFollowup,unknownFollowup],{daily:[],reason:''});
assert.equal(sheets['Daily Dashboard'].rows[15][2],'Employer posted');
assert.equal(sheets['Daily Dashboard'].rows[16][2],datedFollowup[20]);
assert.equal(sheets['Daily Dashboard'].rows[16][3],'Offer');
assert.equal(sheets['Daily Dashboard'].rows[16][4],datedFollowup[2]);
assert.equal(sheets['Daily Dashboard'].rows[17][2],'Unknown');
console.log('Follow-up employer publication date and unknown-date regressions passed.');
// Date boundaries are America/Indianapolis, independently of feed refresh timestamps.
assert.equal(ctx.module.exports.localDay(new Date('2026-11-19T04:59:59Z')),'2026-11-18');
assert.equal(ctx.module.exports.localDay(new Date('2026-11-19T05:00:00Z')),'2026-11-19');
const datedRows=Array.from({length:5},(_,i)=>Object.assign(candidate('dated-'+i),{0:'Applied',1:46344}));
assert.equal(ctx.module.exports.submittedToday(datedRows,new Date('2026-11-19T04:30:00Z')),5);
assert.equal(ctx.module.exports.submittedToday(datedRows,new Date('2026-11-19T12:00:00Z')),0);
assert.ok(ctx.module.exports.todayFormula().includes('Jobs!B2:B'));
assert.equal(dailyModel(candidates,{}, {now}).daily.length,3);
assert.equal(dailyModel(candidates,{}, {now,target:5}).daily.length,5);
const compact=new Map(), propertyApi={setProperty:(k,v)=>compact.set(k,v),getProperty:k=>compact.get(k)};
const many=Array.from({length:700},(_,i)=>'greenhouse:employer:long-identifier-'+i);
ctx.module.exports.saveChunks(propertyApi,'many',many);
assert.ok([...compact.values()].every(v=>v.length<9000));
assert.equal(ctx.module.exports.loadChunks(propertyApi,'many').length,700);
// On-demand verification consumes only unapplied candidates, never submitted roles.
let checks=0;const originalVerify=ctx.verifyHint;ctx.verifyHint=()=>{checks++;return {state:'Verified active',reason:'ATS application fields verified'}};
const pending=Object.assign(candidate('pending'),{23:'Hold',26:'Unverified',27:''});
const done=Object.assign(candidate('done'),{0:'Applied',26:'Unverified',27:''});
const hintRows=[{id:'pending',qualification_category:'Recommended'},{id:'done',qualification_category:'Recommended'}];
ctx.verifyUnapplied(ctx.SpreadsheetApp.getActiveSpreadsheet(),[pending,done],hintRows,8,now);
assert.equal(checks,1);assert.equal(pending[23],'Recommended');assert.equal(done[0],'Applied');ctx.verifyHint=originalVerify;
console.log('Practical workflow tests passed: default three / capacity five, local midnight, actual submission dates, private unapplied verification and chunked properties.');

const localDefer=Object.assign(candidate('local-defer'),{34:46344});
assert.equal(shortlist([localDefer],5,2,new Set(),.725,new Date('2026-11-19T04:30:00Z')).length,0);
// Use the deferral helper directly at the local date boundary; verification age is independent.
assert.equal(ctx.deferred(localDefer,new Date('2026-11-19T04:30:00Z')),true);
assert.equal(ctx.deferred(localDefer,new Date('2026-11-19T05:00:00Z')),false);
console.log('Deferral local-day boundary regression passed.');

// Queue exclusions must match daily exclusions, including history-linked reposts.
for(const status of ['Applied','Interviewing','Offer','Rejected','Withdrawn','Not Interested']){
  const history=Object.assign(candidate('history'),{0:status});
  const repeated=Object.assign(candidate('repeat'),{23:'Hold',29:'history',30:'Possible repost / duplicate; distinct requisitions retained'});
  assert.equal(dailyModel([history,repeated],{},{now}).queue.length,0);
}
const postponed=Object.assign(candidate('postponed'),{34:new Date(now.getTime()+86400000)});
const postponedAlias=Object.assign(candidate('postponed-alias'),{29:'postponed'});
assert.equal(dailyModel([postponed,postponedAlias],{},{now}).queue.length,0);
const similarA=Object.assign(candidate('similar-a','One',90),{23:'Hold',29:'similar-b',30:'Possible repost / duplicate; distinct requisitions retained'});
const similarB=Object.assign(candidate('similar-b','One',89),{23:'Hold',29:'similar-a',30:similarA[30]});
assert.equal(dailyModel([similarA,similarB],{},{now}).queue.length,1);
assert.equal(dailyModel([candidate('legit-a'),candidate('legit-b')],{},{now}).queue.length,2);
assert.equal(ctx.module.exports.queueLabel(candidate('apply'),now),'Apply');
assert.equal(ctx.module.exports.queueLabel(Object.assign(candidate('stretch'),{23:'Stretch'}),now),'Stretch');
assert.equal(ctx.module.exports.queueLabel(Object.assign(candidate('hold'),{23:'Hold'}),now),'Needs Review');
assert.equal(ctx.module.exports.resumeLabel('Design'),'Mechanical Design');

// Existing Jobs native DATE/dropdown columns reject range-level reformatting.
const nativeGetRange=sheets.Jobs.getRange;
sheets.Jobs.getRange=function(r,c,n,m){
  const range=nativeGetRange.call(this,r,c,n,m);
  if([2,18].includes(c))range.setNumberFormat=()=>{throw new Error('Native typed DATE format cannot be overridden')};
  if(c===1)range.setDataValidation=()=>{throw new Error('Native dropdown validation cannot be overridden')};
  return range;
};
ctx.UrlFetchApp.fetch=()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify({...feed,generated_at:new Date().toISOString()})});
ctx.syncJobs();
assert.equal(sheets.Jobs.rows[1][0],'Offer');
assert.equal(sheets.Jobs.rows[1][1],'10/25/26');
assert.equal(sheets.Jobs.rows[1][2],'11/16/26');
assert.equal(sheets.Jobs.rows[1][3],'Private note');
assert.ok(sheets['Daily Dashboard'].rows[5][0].includes('Sources!E2:E1000'));
assert.equal(sheets['Daily Dashboard'].rows[7][4],'Employer posted');
console.log('Dashboard v4 regressions passed: queue history/repost guards, distinct positions, display labels, typed-column-safe synchronization and source freshness.');

const policyNow=new Date('2026-11-25T18:00:00Z');
const recent=Object.assign(candidate('recent'),{20:new Date('2026-10-11T16:00:00Z'),27:policyNow});
const tooOld=Object.assign(candidate('too-old'),{20:new Date('2026-10-10T16:00:00Z'),27:policyNow});
const unknownDate=Object.assign(candidate('no-date'),{20:'',17:new Date('2026-11-25T16:00:00Z'),27:policyNow});
assert.equal(ctx.module.exports.postingWindow(recent,policyNow).age,45);
assert.equal(ctx.module.exports.postingWindow(recent,policyNow).eligible,true);
assert.equal(ctx.module.exports.postingWindow(tooOld,policyNow).eligible,false);
assert.equal(ctx.module.exports.postingWindow(unknownDate,policyNow).eligible,false);
assert.equal(dailyModel([tooOld,unknownDate],{},{now:policyNow}).queue.length,0);
assert.equal(dailyModel([recent],{},{now:new Date('2026-11-26T18:00:00Z')}).daily.length,0);
const canonical=Object.assign([...recent],{15:'canonical',29:'alias',30:'Canonical requisition; 1 aliases retained'});
const duplicate=Object.assign([...recent],{15:'alias',23:'Duplicate',29:'canonical',30:'Exact requisition alias; canonical canonical'});
assert.equal(dailyModel([canonical,duplicate],{},{now:policyNow}).queue.length,1);
const hidden=[],shown=[],privateProps=new Map(),visibilityProps={getProperty:k=>privateProps.get(k),setProperty:(k,v)=>privateProps.set(k,v)};
const visibilitySheet={hideRows:r=>hidden.push(r),showRows:r=>shown.push(r)};
duplicate[1]='';duplicate[2]='';duplicate[3]='';duplicate[34]='';
ctx.module.exports.refreshDuplicateVisibility({getSheetByName:()=>visibilitySheet},[canonical,duplicate],visibilityProps);
assert.deepEqual(hidden,[3]);duplicate[0]='Applied';duplicate[3]='Keep my application note';
ctx.module.exports.refreshDuplicateVisibility({getSheetByName:()=>visibilitySheet},[canonical,duplicate],visibilityProps);
assert.deepEqual(shown,[3]);assert.equal(duplicate[3],'Keep my application note');
console.log('Recency/dedup regressions passed: rolling 45 days, unknown/future dates, no first-seen substitution, one representative and reversible history-safe alias collapse.');

const freshNow=new Date('2026-11-30T18:00:00Z');
const freshJob=(id,age=0,company='New employer',priority=70)=>Object.assign(candidate(id,company,priority),{20:new Date(freshNow.getTime()-age*86400000),27:freshNow});
const older=freshJob('older',10,'Old employer',99),five=freshJob('five',5,'Five day employer',65),sameDay=freshJob('today',0,'Today employer',60);
assert.equal(dailyModel([older,five,sameDay],{},{now:freshNow,target:1}).ids[0],'today');
assert.equal(dailyModel([older,five],{},{now:freshNow,target:1}).ids[0],'five');
const previousFresh=dailyModel([five],{},{now:freshNow,target:1});
assert.equal(dailyModel([five,sameDay],previousFresh,{now:freshNow,target:1}).ids[0],'today');
const spaceHistory=Array.from({length:10},(_,i)=>Object.assign(freshJob('sx-history-'+i,1,'SpaceX'),{0:i===0?'Rejected':i===1?'Withdrawn':'Applied',1:'2026-11-02'}));
const sx=freshJob('sx-new',0,'SpaceX'),nonSx=freshJob('other',1,'Other');
assert.equal(ctx.module.exports.companyQuota(spaceHistory,'SpaceX',freshNow).remaining,0);
assert.equal(ctx.module.exports.companyQuota(spaceHistory,'SpaceX',freshNow).nextAvailable,'2026-12-02');
const capped=dailyModel([...spaceHistory,sx,nonSx],{},{now:freshNow});
assert.ok(!capped.ids.includes('sx-new'));assert.ok(capped.queue.every(r=>r[4]!=='SpaceX'));
assert.ok(capped.newRoles.some(r=>r[15]==='sx-new')); // visible only as limit-reached watch item
const nine=spaceHistory.slice(0,9),sx2=freshJob('sx-new-2',1,'SpaceX');
assert.equal(dailyModel([...nine,sx,sx2],{},{now:freshNow,target:5}).daily.length,1);
assert.equal(ctx.module.exports.companyQuota(spaceHistory,'SpaceX',new Date('2026-12-02T18:00:00Z')).count,0);
const unknownApplication=Object.assign(freshJob('unknown-app',0,'SpaceX'),{0:'Applied',1:''});
assert.equal(ctx.module.exports.companyQuota([unknownApplication],'SpaceX',freshNow).blocked,true);
assert.ok(capped.newRoles.every(r=>ctx.module.exports.postingWindow(r,freshNow).age<=5));
assert.ok(capped.newRoles.every(r=>!capped.ids.includes(r[15])));
console.log('Fresh-priority / application-limit tests passed: day 0–5 dominance, displacing older assignments, rolling cap including rejected/withdrawn, available-slot bounds, release estimate and separate watch-only new roles.');


// Fresh, plausible Stretch candidates must not be buried by old Review records.
const freshStretch=Object.assign(candidate('fresh-stretch','RTX'),{23:'Stretch',20:new Date(Date.now()-86400000),9:65});
const olderReview=Object.assign(candidate('older-review','RTX'),{23:'Hold',5:'Mechanical Engineer I',20:new Date(Date.now()-8*86400000),9:90});
assert.equal(dailyModel([olderReview,freshStretch],{},{now,queueLimit:12}).queue[0][15],'fresh-stretch');
for(const title of ['Mechanical Assembler II (1st Shift)','Mechanical Engineer Intern','Mechanical Engineer Co-Op']){
  const out=Object.assign(candidate('scope'),{5:title,23:'Hold'});
  assert.equal(dailyModel([out],{},{now}).queue.length,0);
}
console.log('Recent audit regressions passed: fresh candidates ahead of older reviews, non-engineering/internship queue exclusions, employer calendar dates.');


// Industry preference is selection-only, with one policy supplied by preferences/feed.
const industryPrefs=JSON.parse(fs.readFileSync('config/preferences.json','utf8'));
const industryOptions={distribution:industryPrefs.industry_distribution,selection:industryPrefs.industry_selection,industries:new Map(),now};
const pool=[];
for(const [group,n] of [['defense',24],['non_defense',16]])for(let i=0;i<n;i++){
 const r=candidate(group+i,group+' company '+Math.floor(i/2),80);r[20]=new Date(Date.now()-2*86400000);
 pool.push(r);industryOptions.industries.set(r[15],{group,category:group==='defense'?'defense':i<8?'medical':i<12?'robotics':'consumer',features:['design','mechanisms']});
}
const choose=(xs,limit=24,opts=industryOptions)=>ctx.selectIndustry(xs,limit,xs,opts);
const balanced=choose(pool);
assert.equal(balanced.length,24);
assert.equal(ctx.industrySummary(balanced,industryOptions).defense,16);
assert.equal(ctx.industrySummary(balanced,industryOptions).non_defense,8);
assert.equal(ctx.industrySummary(choose(pool,5),industryOptions).defense,3);
const scarce=choose(pool.filter(r=>industryOptions.industries.get(r[15]).group==='defense'||r[15]==='non_defense0'));
assert.equal(scarce.length,24);assert.equal(ctx.industrySummary(scarce,industryOptions).non_defense,1);
const onlyNon=choose(pool.filter(r=>industryOptions.industries.get(r[15]).group==='non_defense'));
assert.equal(onlyNon.length,16);assert.equal(ctx.industrySummary(onlyNon,industryOptions).defense,0);
const exceptional=pool.map(r=>Object.assign([...r],{9:industryOptions.industries.get(r[15]).group==='defense'?100:60}));
assert.equal(ctx.industrySummary(choose(exceptional),industryOptions).defense,24);
const freshDefense=pool.map(r=>Object.assign([...r],{20:new Date(Date.now()-(industryOptions.industries.get(r[15]).group==='defense'?1:10)*86400000)}));
assert.equal(ctx.industrySummary(choose(freshDefense),industryOptions).defense,24);
const duplicates=[...pool,Object.assign([...pool[0]],{15:'alias',29:pool[0][15]})];
industryOptions.industries.set('alias',industryOptions.industries.get(pool[0][15]));
const dedup=choose(duplicates);assert.equal(new Set(dedup.map(r=>r[15])).size,dedup.length);assert.ok(!(dedup.some(r=>r[15]==='alias')&&dedup.some(r=>r[15]===pool[0][15])));
const constrained=pool.map((r,i)=>Object.assign([...r],i===0?{0:'Applied'}:i===1?{0:'Rejected'}:i===2?{0:'Not Interested'}:i===3?{34:new Date(Date.now()+86400000)}:i===4?{26:'Confirmed closed'}:i===5?{33:false,4:'RTX'}:{}));
const constrainedModel=ctx.dailyModel(constrained,{},industryOptions);
assert.ok(constrainedModel.queue.every(r=>r[0]==='Not Applied'&&r[4]!=='RTX'&&r[26]!=='Confirmed closed'&&!r[34]));
const recentDefense=Array.from({length:8},(_,i)=>Object.assign([...pool[i]],{0:'Applied',1:new Date(Date.now()-86400000)}));
const diverse=ctx.dailyModel([...pool,...recentDefense],{},{...industryOptions,target:3});
assert.ok(diverse.daily.some(r=>industryOptions.industries.get(r[15]).group==='non_defense'));
assert.equal(ctx.industryPolicy({distribution:{defense:.65,medical:.5}}),null);
console.log('Industry tests passed: 16/8 target, small queues, shortages/backfill, exceptional fit, freshness protection, history diversity, duplicate and application safeguards.');

const reviewRows=[0,7,8,14,15,45,46].map(age=>Object.assign(freshJob('d'+age,age),{7:80,14:'https://example.com',16:'Seen in latest search',27:freshNow}));
const unknown=Object.assign([...reviewRows[0]],{15:'unknown',20:'Unknown',33:false});
const blockedForm=Object.assign([...reviewRows[0]],{15:'blockedForm',26:'Unverified',28:'HTTP 403'});
const groups=ctx.reviewGroups([...reviewRows,unknown,blockedForm,Object.assign([...unknown],{4:'RTX',15:'blocked'})],{feedFresh:true},freshNow);
assert.deepStrictEqual(Object.values(groups).map(a=>a.length),[2,2,0,1,2,1]);
assert.match(ctx.evidenceLabel(blockedForm,freshNow),/Listed by employer.*403/);
console.log('Phase 1 review windows, unknown dates, blocked forms and employer exclusion passed.');
const strongFresh=Object.assign([...reviewRows[0]],{7:50,9:99,23:'Recommended',26:'Verified active'});
assert.equal(Object.values(ctx.reviewGroups([strongFresh],{feedFresh:true},freshNow))[0].length,1);
