/** @OnlyCurrentDoc */
/* Bound to your tracker: Extensions > Apps Script. No credentials in source. */
const HEADERS = ['Status','Applied date','Follow-up','Notes','Company','Job title','Location','Role fit','Location fit','Priority','Experience','Salary','Flags','Why match','Link','Job ID','Availability','First seen','Last seen','Source','Employer posted','Posting age (days)','Recency points','Recommendation','May 2027 eligibility','Fit reason','Availability state','Active confirmed','Verification detail','Related posting IDs','Duplicate review','Resume variant','Verified at','Queue eligible','Deferred until'];
const STATUSES = ['Not Applied','Applied','Interviewing','Offer','Rejected','Not Interested','Withdrawn'];
const QUEUE_HEADERS = ['Assignment','Recommendation','Company','Job / employer link','Location','Priority','Employer posted','Experience / May 2027 eligibility','Availability / duplicate check','Resume','Reason / next check','Record'];
const SCRIPT_VERSION = 'phase1-v9.1';
const MAX_POSTING_AGE_DAYS = 45;
const FRESH_PRIORITY_DAYS = 7;
const DECISIONS = ['Recommended','Stretch','Hold','Closed','Duplicate','Ineligible'];
const SOURCE_HEADERS = ['Company','Status','Collected','Matched','Checked at','Scope','Error','Careers URL','Context'];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Job search').addItem('Refresh jobs','syncJobs').addItem('Refresh dashboard / refill','refreshViews').addItem('Show up to five recommendations','showFiveRecommendations').addItem('Set up daily refresh','installDailyTrigger').addToUi();
}

function onEdit(e) {
  if (!e || e.range.getSheet().getName() !== 'Jobs' || (e.range.getColumn() > 4 && e.range.getColumn() !== 35) || e.range.getLastRow() < 2) return;
  const lock = LockService.getDocumentLock();
  if (!lock.tryLock(500)) return;
  try { refreshViews({skipVerification:true}); } finally { lock.releaseLock(); }
}

function textCell(value) {
  if (typeof value === 'number' || value instanceof Date) return value;
  const s = value == null ? '' : String(value);
  return /^[=+@\-]/.test(s) ? "'" + s : s;
}

function fitSummary(j){
  const terms=j.screening_evidence?.hardware_terms||[];
  const text=terms.length?'Matches '+terms.slice(0,5).join(', '):j.fit_reason||j.decision_reason||'Automatic screening pending';
  return text.length<=145?text:text.slice(0,142).replace(/\s+\S*$/,'')+'…';
}

function autoFields(j) {
  if (!/^https:\/\//i.test(j.url)) throw new Error('Invalid job link: ' + j.id);
  const title = String(j.title).replace(/"/g,'""');
  const url = String(j.url).replace(/"/g,'""');
  return [textCell(j.company), '=HYPERLINK("'+url+'","'+title+'")', textCell(j.location), Number(j.role_score), textCell(j.location_fit), Number(j.priority), textCell(j.experience), textCell(j.salary), textCell(j.flags), textCell(j.evidence), j.url, textCell(j.id), textCell(j.availability), j.first_seen ? new Date(j.first_seen) : '', j.last_seen ? new Date(j.last_seen) : '', textCell(j.source),
    postingDate(j.posted_at), j.posting_age ?? 'Unknown', Number(j.recency_points || 0),
    DECISIONS.includes(j.category) ? j.category : 'Hold',
    textCell([j.start_eligibility || 'Timing not stated',...(j.caveats||[]).filter(c=>!c.includes('timing')&&!c.includes('start date'))].join(' | ').slice(0,200)),
    textCell(fitSummary(j)), textCell(j.availability_state || 'Unverified'), postingDate(j.last_confirmed_active), textCell(j.verification_detail || 'Employer URL not verified'), textCell((j.related_ids || []).join(' | ')), textCell(j.duplicate_state || ''), textCell(resumeLabel(j.resume_variant)), postingDate(j.availability_checked_at), j.queue_eligible === true];
}

function postingDate(value) {
  const ms = Date.parse(value || '');
  if (!Number.isFinite(ms) || ms > Date.now()) return '';
  // Date-only employer metadata is a calendar day, not midnight UTC (which
  // displays as the preceding day in Indianapolis). Keep that stated day.
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value)+'T12:00:00Z' : ms);
}

function validateFeed(feed) {
  if (feed.schema_version !== 1 || !Array.isArray(feed.jobs) || !Array.isArray(feed.source_status) || !Number.isFinite(Date.parse(feed.generated_at))) throw new Error('Feed schema is invalid');
  const ids = new Set();
  feed.jobs.forEach(j => {
    if (!j.id || ids.has(j.id) || !j.title || !/^https:\/\//.test(j.url) || !Number.isFinite(j.role_score) || !Number.isFinite(j.priority)) throw new Error('Invalid or duplicate job: '+j.id);
    ids.add(j.id);
  });
  if (feed.jobs.length > 20000) throw new Error('Feed exceeds supported 20,000 jobs');
}

function indexRows(rows) {
  const index = new Map();
  rows.forEach((r,i) => {
    const id = String(r[15] || '');
    if (id && index.has(id)) throw new Error('Duplicate Sheet job ID: '+id+'. Resolve before sync.');
    if (id) index.set(id,i+2);
  });
  return index;
}

function syncJobs() {
  const lock = LockService.getDocumentLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if(ss.setSpreadsheetTimeZone)ss.setSpreadsheetTimeZone('America/Indianapolis');
    const cfg = ss.getSheetByName('Settings');
    const feedUrl = String(cfg.getRange('B2').getValue()).trim();
    if (!/^https:\/\/raw\.githubusercontent\.com\//.test(feedUrl)) throw new Error('Set Settings!B2 to your raw GitHub data/jobs.json URL.');
    const response = UrlFetchApp.fetch(feedUrl+(feedUrl.includes("?")?"&":"?")+"sync="+Date.now(),{muteHttpExceptions:true});
    if (response.getResponseCode() !== 200) throw new Error('Feed HTTP '+response.getResponseCode()+'. Existing jobs were preserved.');
    const feed = JSON.parse(response.getContentText());
    validateFeed(feed);
    const priorStamp=cfg.getRange('B3').getValue();
    if(Date.parse(feed.generated_at)<Date.parse(priorStamp)||Date.parse(feed.generated_at)>Date.now()+3600000)
      throw Error('Feed clock invalid or stale, older than the last import');
    if(feed.source_status.length&&!feed.source_status.some(s=>s.status==='ok')){
      sourceHealth(ss,feed);
      throw Error('No complete sources. Check Source Health.');
    }
    const maxAge = Number(feed.preferences && feed.preferences.stale_after_hours) || 36;
    if (Date.now()-Date.parse(feed.generated_at)>maxAge*3600000) throw new Error('Feed is stale. Run the GitHub collector first. Existing jobs were preserved.');
    const sh = ss.getSheetByName('Jobs');
    if (sh.getMaxColumns() < HEADERS.length) sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length-sh.getMaxColumns());
    const existing = sh.getRange(1, 1, 1, HEADERS.length).getValues()[0];
    if (existing.some((value, i) => i < 20 ? value !== HEADERS[i] : value && value !== HEADERS[i])) {
      throw new Error('Unexpected Jobs headers. Restore the expected headers before sync.');
    }
    sh.getRange(1, 21, 1, HEADERS.length - 20).setValues([HEADERS.slice(20)]);
    const lastExisting = sh.getLastRow();
    const rows = lastExisting > 1 ? sh.getRange(2, 1, lastExisting - 1, HEADERS.length).getValues() : [];
    const index = indexRows(rows);
    if(sh.getMaxColumns()>=38){
      const headers=sh.getRange(1,36,1,3).getValues()[0];
      if(headers.some((v,i)=>v&&v!==['Qualification alignment','Information confidence','Employer update'][i]))
        throw Error('Unexpected data in Jobs AJ:AL. Preserve custom columns before sync.');
    }
    const newJobs = feed.jobs.filter(j => !index.has(j.id));
    const last = Math.max(2, lastExisting + newJobs.length);
    if (last > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), last - sh.getMaxRows());
    const byId = new Map(feed.jobs.map(j => [j.id, j]));
    const states = new Map(feed.source_status.map(source => [source.source, source.status]));

    // Batch contiguous automated writes. Keep historical first-seen and all A:D values.
    let start = 0;
    let batch = [];
    const flush = () => {
      if (batch.length) sh.getRange(start, 5, batch.length, HEADERS.length - 5).setValues(batch);
      batch = [];
    };
    rows.forEach((row, i) => {
      const j = byId.get(String(row[15]));
      if (!j) {
        flush();
        if (row[15]) {
          sh.getRange(i + 2, 17).setValue(states.get(String(row[19])) === 'ok'
            ? 'Not seen in latest complete search' : 'Source incomplete / unavailable; retained');
          sh.getRange(i + 2, 24).setValue('Hold');
        }
        return;
      }
      if (!batch.length) start = i + 2;
      const fields = autoFields(j);
      if (row[17] !== '') fields[13] = row[17];
      batch.push(fields);
    });
    flush();
    if (newJobs.length) {
      sh.getRange(lastExisting + 1, 1, newJobs.length, HEADERS.length)
        .setValues(newJobs.map(j => ['Not Applied', '', '', '', ...autoFields(j), '']));
    }
    sh.getRange(2,35,last-1,1).setNumberFormat('mm/dd/yy');
    sh.getRange(2,28,last-1,1).setNumberFormat('mmm d, yyyy hh:mm');
    sh.getRange(2,33,last-1,1).setNumberFormat('mmm d, yyyy hh:mm');
    // Preserve native table dropdowns and typed DATE columns (A:D and R:S).
    // Reapplying range validation/number formats to typed columns can abort sync.
    sh.getRange(2,21,last-1,1).setNumberFormat('mmm d, yyyy');
    const values = feed.source_status.map(s=>[s.company,s.status,s.collected,s.matched,new Date(s.checked_at),s.scope,s.error || '',s.careers_url,s.context]);
    writeSourceStatus(ss, values);
    sourceHealth(ss,feed);
    // AJ:AL are generated. Keep user deferrals in AI outside every write.
    if(sh.getMaxColumns()<38)sh.insertColumnsAfter(sh.getMaxColumns(),38-sh.getMaxColumns());
    const details=j=>[j?.alignment||({Recommended:'Likely',Stretch:'Stretch',Ineligible:'Ineligible'}[j?.qualification_category]||'Needs review'),
      j?.information_confidence||(j?.posted_at&&j?.screening_evidence?'Medium':'Low'),textCell(j?.employer_updated_at||'')];
    const extra=[['Qualification alignment','Information confidence','Employer update'],...rows.map(r=>details(byId.get(String(r[15])))),...newJobs.map(details)];
    sh.getRange(1,36,extra.length,3).setValues(extra);
    cfg.getRange('B3').setValue(new Date(feed.generated_at));
    cfg.getRange('B5').setValue('Sync in progress');



    PropertiesService.getDocumentProperties().setProperty('shortlistLimit', String(Number(feed.preferences && feed.preferences.shortlist_limit)||12));
    PropertiesService.getDocumentProperties().setProperty('shortlistPerCompany', String(Number(feed.preferences && feed.preferences.shortlist_per_company)||2));
    PropertiesService.getDocumentProperties().setProperty('industryPolicy', JSON.stringify({distribution:feed.preferences?.industry_distribution||{},selection:feed.preferences?.industry_selection||{}}));
    saveChunks(PropertiesService.getDocumentProperties(),'industryHints',feed.jobs.map(j=>[j.id,j.industry_group||'uncertain',j.industry_category||'unknown',j.similar_role_features||[]]));
    saveChunks(PropertiesService.getDocumentProperties(),'defenseIds',feed.jobs.filter(j=>j.defense).map(j=>j.id));
    saveChunks(PropertiesService.getDocumentProperties(),'verificationHints',feed.jobs.filter(j=>j.queue_eligible).map(j=>({id:j.id,url:j.url,provider_job_id:j.provider_job_id,detail_api:j.detail_api,qualification_category:j.qualification_category,decision_reason:j.decision_reason})));
    PropertiesService.getDocumentProperties().setProperty('priorityQueueLimit', String(feed.preferences?.priority_queue_limit || 24));
    PropertiesService.getDocumentProperties().setProperty('dailyTarget', String(feed.preferences?.daily_target || 3));
    refreshViews();
    cfg.getRange('B23').setValue('Three Recommended daily; capacity five. Priority Queue: up to 24 Apply / Stretch / Needs Review, two per employer.');
    cfg.getRange('B24').setValue('Apply = Recommended; Needs Review = Hold / verification needed. Missing May 2027 timing is a caveat, not confirmed eligibility.');
    cfg.getRange('B25').setValue('Bound script '+SCRIPT_VERSION+'; successful sync '+new Date().toISOString());
    cfg.getRange('B26').setValue('Today +45 recency points; days 1–5 +36; 6–10 +15; 11–20 +6; older +0. Fresh eligible roles take priority within recommendation category.');
    cfg.getRange('B27').setValue('Daily / Priority Queue: original employer publication within '+MAX_POSTING_AGE_DAYS+' calendar days; unknown dates withheld. Older Jobs and follow-ups retained.');
    cfg.getRange('B28').setValue('Industry-balanced selection active; eligibility, freshness, employer limits and existing trigger retained.');
    cfg.getRange('B4').setValue(new Date());
    cfg.getRange('B5').setValue('Sync succeeded; '+feed.jobs.length+' feed jobs; '+feed.source_status.filter(s=>s.status!=='ok').length+' sources need review');
    cfg.getRange('B16').setValue(feed.source_status.length+' configured employer sources.');
  } catch(e) {
    SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Settings').getRange('B5').setValue('Sync failed: '+e.message);
    throw e;
  } finally { lock.releaseLock(); }
}

function writeSourceStatus(ss, values) {
  let sh=ss.getSheetByName('Sources');
  if(!sh){sh=ss.insertSheet('Sources');sh.getRange(1,1,1,9).setValues([SOURCE_HEADERS]);}
  // Typed Sheets columns reject clearContent/setNumberFormat. Values-only writes
  // avoid the archive-on-every-sync loop; retain existing native table and history.
  const previous=sh.getLastRow();
  if(values.length)sh.getRange(2,1,values.length,9).setValues(values.map(r=>r.map(textCell)));
  if(previous>values.length+1)sh.getRange(values.length+2,1,previous-values.length-1,9).setValues(Array.from({length:previous-values.length-1},()=>Array(9).fill('')));
  if(sh.setFrozenRows)sh.setFrozenRows(1);
}

function saveChunks(props,key,values){
  // Keep each property well below the Apps Script 9 KB per-value limit.
  const chunks=[];let current=[];
  for(const value of values){const next=[...current,value];if(JSON.stringify(next).length>3000&&current.length){chunks.push(current);current=[value];}else current=next;}
  if(current.length)chunks.push(current);
  chunks.forEach((v,i)=>props.setProperty(key+i,JSON.stringify(v)));
  props.setProperty(key+'Count',String(chunks.length));
}
function loadChunks(props,key){const n=Number(props.getProperty(key+'Count'));if(!Number.isFinite(n)||n===0)return [];
  return Array.from({length:n},(_,i)=>JSON.parse(props.getProperty(key+i)||'[]')).flat();}

function localDay(value=new Date()){
  if(typeof Utilities!=='undefined'&&Utilities.formatDate)return Utilities.formatDate(value,'America/Indianapolis','yyyy-MM-dd');
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Indianapolis',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value);
  const d=Object.fromEntries(parts.map(p=>[p.type,p.value]));return d.year+'-'+d.month+'-'+d.day;
}
function calendarDate(value){
  if(value instanceof Date)return Number.isFinite(value.getTime())?localDay(value):'';
  if(typeof value==='number')return new Date((Math.floor(value)-25569)*86400000).toISOString().slice(0,10);
  const text=String(value||'');if(/^\d{4}-\d{2}-\d{2}$/.test(text))return text;
  const m=text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if(m)return String(m[3].length===2?'20'+m[3]:m[3])+'-'+m[1].padStart(2,'0')+'-'+m[2].padStart(2,'0');
  return '';
}
function submittedToday(rows,now=new Date()){const day=localDay(now);return rows.filter(r=>['Applied','Interviewing','Offer','Rejected','Withdrawn'].includes(r[0])&&calendarDate(r[1])===day).length;}

function verifyHint(hint){
  const [provider,slug,raw]=hint.id.split(':');const req=hint.provider_job_id||raw;
  function get(url){const r=UrlFetchApp.fetch(url,{muteHttpExceptions:true});return {code:r.getResponseCode(),text:r.getContentText()};}
  let detail,signal='',url=hint.url;
  try{
    if(provider==='greenhouse'){
      const r=get('https://boards-api.greenhouse.io/v1/boards/'+slug+'/jobs/'+req+'?questions=true');
      if([404,410].includes(r.code))return {state:'Confirmed closed',reason:'Official ATS detail HTTP '+r.code};
      if(r.code!==200)return {state:'Unverified',reason:'ATS check HTTP '+r.code};
      detail=JSON.parse(r.text);if(String(detail.id)!==String(req))return {state:'Unverified',reason:'ATS identity mismatch'};
      if(detail.application_deadline&&Date.parse(detail.application_deadline)<Date.now())return {state:'Confirmed closed',reason:'Employer application deadline passed'};
      if((detail.questions||[]).some(q=>(q.fields||[]).length))signal='Official ATS publishes application fields';
      url=detail.absolute_url||url;
    }else if(provider==='workday'&&hint.detail_api){
      const r=get(hint.detail_api);if([404,410].includes(r.code))return {state:'Confirmed closed',reason:'Official ATS detail HTTP '+r.code};
      if(r.code!==200)return {state:'Unverified',reason:'ATS check HTTP '+r.code};detail=JSON.parse(r.text).jobPostingInfo||{};
      if(detail.canApply===false)return {state:'Confirmed closed',reason:'Workday canApply=false'};
      if(detail.canApply===true)signal='Workday canApply=true';
    }else if(provider==='lever'){
      const r=get('https://api.lever.co/v0/postings/'+slug+'/'+req);if([404,410].includes(r.code))return {state:'Confirmed closed',reason:'Official ATS detail HTTP '+r.code};
      if(r.code!==200)return {state:'Unverified',reason:'ATS check HTTP '+r.code};detail=JSON.parse(r.text);url=detail.applyUrl||url;
    }else return {state:'Unverified',reason:'Collector recheck pending; application form evidence remains inconclusive'};
    if(!/^https:\/\//.test(url))return {state:'Unverified',reason:'HTTPS employer application URL unavailable'};
    const page=get(url);if(page.code!==200)return {state:'Unverified',reason:'Application URL check HTTP '+page.code};
    if(/this (?:job|position|posting|role) (?:is |has been )?(?:no longer available|no longer accepting applications|closed|removed|filled|expired)/i.test(page.text))return {state:'Confirmed closed',reason:'Employer page explicitly states closure'};
    if(/<form\b/i.test(page.text)&&/<(?:input|textarea)\b/i.test(page.text)&&/resume|candidate|email/i.test(page.text)&&/type=["']submit|submit.{0,30}application/i.test(page.text))signal=signal||'Public application form and applicant fields are available';
    return signal?{state:'Verified active',reason:signal+'; no submission attempted; interview activity unknown'}:{state:'Unverified',reason:'Listing accessible; application-enabled state unconfirmed'};
  }catch(e){return {state:'Unverified',reason:'Automatic verification unavailable: '+String(e.message).slice(0,120)};}
}

function verifyUnapplied(ss,rows,hints,budget=8,now=new Date()){
  const byId=new Map(hints.map(h=>[h.id,h]));const sh=ss.getSheetByName('Jobs');
  const blocked=blockedOpportunityIds(rows,now);
  const quota=companyQuota(rows,'SpaceX',now);
  const candidates=rows.map((r,i)=>({r,i,h:byId.get(String(r[15]))})).filter(o=>(String(o.r[4]).toLowerCase()!=='spacex'||!quota.blocked)&&o.h&&o.r[16]==='Seen in latest search'&&o.r[33]===true&&
      !(/HTTP (403|429)/.test(o.r[28])&&ageHours(o.r[32],now)<72)&&o.h.qualification_category==='Recommended'&&postingWindow(o.r,now).eligible&&o.r[0]==='Not Applied'&&!deferred(o.r,now)&&(!o.r[29]||/^Canonical requisition;/.test(o.r[30]))&&!relatedIds(o.r).some(id=>blocked.has(id))&&o.r[23]!=='Ineligible'&&o.r[23]!=='Closed'&&(o.r[26]!=='Verified active'||ageHours(o.r[27],now)>24))
    .sort((a,b)=>Number(postingWindow(a.r,now).age>7)-Number(postingWindow(b.r,now).age>7)||b.r[9]-a.r[9]).slice(0,budget);
  for(const {r,i,h} of candidates){const checked=verifyHint(h);r[26]=checked.state;r[28]=checked.reason;r[32]=now;
    if(checked.state==='Verified active'){r[27]=now;r[23]='Recommended';}else r[23]=checked.state==='Confirmed closed'?'Closed':'Hold';
    for(const c of [23,26,27,28,32])sh.getRange(i+2,c+1).setValue(textCell(r[c]));
  }
  return candidates.length;
}

function ageHours(value, now=new Date()) {
  const t = value instanceof Date ? value.getTime() : Date.parse(value || '');
  return Number.isFinite(t) ? (now.getTime()-t)/3600000 : Infinity;
}

function deferred(row,now){const day=calendarDate(row[34]);return !!day&&day>=localDay(now);}

function postingWindow(row,now=new Date()){
  const day=calendarDate(row[20]),today=localDay(now);
  if(!day)return {eligible:false,age:null,reason:'Employer posting date unknown'};
  const age=Math.round((Date.parse(today+'T00:00:00Z')-Date.parse(day+'T00:00:00Z'))/86400000);
  return {eligible:Number.isFinite(age)&&age>=0&&age<=MAX_POSTING_AGE_DAYS,age,reason:age<0?'Employer posting date is in the future':age>MAX_POSTING_AGE_DAYS?'Employer posting is older than '+MAX_POSTING_AGE_DAYS+' days':'Within '+MAX_POSTING_AGE_DAYS+' days'};
}

function refreshDuplicateVisibility(ss,rows,props){
  const sh=ss.getSheetByName('Jobs');
  if(!sh.hideRows||!sh.showRows)return;
  const previous=new Set(loadChunks(props,'hiddenDuplicateIds'));
  const hidden=new Set();
  rows.forEach((r,i)=>{
    // Collapse redundant aliases, but keep any manually annotated record visible.
    const alias=/^Exact requisition alias; canonical /.test(r[30])&&r[0]==='Not Applied'&&![r[1],r[2],r[3],r[34]].some(Boolean);
    if(alias){hidden.add(String(r[15]));if(!previous.has(String(r[15])))sh.hideRows(i+2);}
    else if(previous.has(String(r[15])))sh.showRows(i+2);
  });
  saveChunks(props,'hiddenDuplicateIds',[...hidden]);
}

function relatedIds(row){return String(row[29]||'').split(' | ').filter(Boolean);}
function blockedOpportunityIds(rows,now=new Date()){
  return new Set(rows.filter(r=>r[0]!=='Not Applied'||deferred(r,now)).map(r=>String(r[15])));
}
function resumeLabel(value){return !value||value==='Design'?'Mechanical Design':value;}
function queueLabel(row,now=new Date(),blocked=new Set()){
  return ready(row,now,blocked)?'Apply':row[23]==='Stretch'?'Stretch':'Needs Review';
}

function calendarShift(day,n){return new Date(Date.parse(day+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);}
function companyQuota(rows,company,now=new Date()){
  const limit=company.toLowerCase()==='spacex'?10:Infinity,windowDays=30,day=localDay(now),start=calendarShift(day,1-windowDays);
  const submitted=rows.filter(r=>String(r[4]).toLowerCase()===company.toLowerCase()&&['Applied','Interviewing','Offer','Rejected','Withdrawn'].includes(r[0]));
  const unknown=submitted.filter(r=>!calendarDate(r[1])||calendarDate(r[1])>day).length;
  const dated=[...new Map(submitted.filter(r=>calendarDate(r[1])>=start&&calendarDate(r[1])<=day).map(r=>[String(r[15]),calendarDate(r[1])])).values()].sort();
  let nextAvailable='';
  if(Number.isFinite(limit)&&dated.length>=limit&&!unknown){for(const date of dated){const release=calendarShift(date,windowDays);if(dated.filter(d=>d>=calendarShift(release,1-windowDays)).length<limit){nextAvailable=release;break;}}}
  return {company,limit,windowDays,count:dated.length,unknown,remaining:unknown&&Number.isFinite(limit)?0:Math.max(0,limit-dated.length),blocked:Number.isFinite(limit)&&(dated.length>=limit||unknown>0),nextAvailable};
}
function comparePriority(a,b,now=new Date()){
  const ageA=postingWindow(a,now).age,ageB=postingWindow(b,now).age;
  const band=age=>age===0?0:age!==null&&age<=FRESH_PRIORITY_DAYS?1:2;
  return band(ageA)-band(ageB)||(band(ageA)<2?ageA-ageB:0)||b[9]-a[9]||String(a[15]).localeCompare(String(b[15]));
}

function ready(row, now=new Date(), appliedIds=new Set()) {
  const related = relatedIds(row);
  return postingWindow(row,now).eligible && !/manufacturing|production|process|industrial|tooling|factory automation|supplier development|welding|sourcing|procurement|construction|HVAC|technician|assembler|\bintern(?:ship)?\b|\bco[ -]?op\b|field service/i.test(row[5]) && row[0] === 'Not Applied' && row[33] === true && Number(row[9]) >= 55 && row[23] === 'Recommended' && row[26] === 'Verified active' &&
    ageHours(row[27], now) <= 72 && ageHours(row[27], now) >= -1  &&
    !/Deprioritized|Location review/.test(row[8]) && !deferred(row, now) &&
    !related.some(id => appliedIds.has(id)) && !/Possible repost|Exact requisition alias/.test(row[30]);
}

function queueCandidates(rows, now=new Date(),includeLimited=false) {
  const blocked=blockedOpportunityIds(rows,now);
  const quota=companyQuota(rows,'SpaceX',now);
  return rows.filter(r => (includeLimited||String(r[4]).toLowerCase()!=='spacex'||!quota.blocked)&&postingWindow(r,now).eligible && r[15] && r[0] === 'Not Applied' && r[33] === true &&
    ['Recommended','Stretch','Hold'].includes(r[23]) && (r[16] === 'Seen in latest search' || r[26] === 'Verified active' && ageHours(r[27],now)<=72) && r[26] !== 'Confirmed closed' && !/manufacturing|production|process|industrial|tooling|factory automation|supplier development|welding|sourcing|procurement|construction|HVAC|technician|assembler|\bintern(?:ship)?\b|\bco[ -]?op\b|field service/i.test(r[5]) && !deferred(r, now) && !/Deprioritized|Location review/.test(r[8]) &&
    Number(r[9]) >= 55 && !relatedIds(r).some(id=>blocked.has(id)) && !/Exact requisition alias/.test(r[30])).sort((a,b) => {
      const rank = r => ready(r, now,blocked) ? 0 : r[23] === 'Hold' && (/entry.level|new.grad|early.career|engineer i\b/i.test(r[5]) || /^(0|1)\+/.test(r[10])) ? 1 : r[23] === 'Stretch' ? 2 : 3;
      const band = r => {const age=postingWindow(r,now).age;return age===0?0:age!==null&&age<=FRESH_PRIORITY_DAYS?1:2;};
      return Number(!ready(a,now,blocked))-Number(!ready(b,now,blocked)) || band(a)-band(b) || rank(a)-rank(b) || comparePriority(a,b,now);
    });
}

function industryInfo(row,options={}){
  const m=options.industries instanceof Map?options.industries.get(String(row[15])):null;
  return m||{group:options.defenseIds?.has(String(row[15]))?'defense':'uncertain',category:'unknown',features:[]};
}
function industryPolicy(options={}){
  const d=options.distribution||{};
  return Number.isFinite(d.defense)&&d.defense>=0&&d.defense<=1&&Math.abs(Object.values(d).reduce((a,b)=>a+Number(b),0)-1)<.001?d:null;
}
function selectIndustry(candidates,limit,rows,options={},seed=[]){
  const policy=industryPolicy(options),settings=options.selection||{},now=options.now||new Date();
  const perCompany=options.perCompany||2,quota=companyQuota(rows,'SpaceX',now);
  const result=[],counts=new Map(),ids=new Set();
  function compatible(r){const company=String(r[4]).toLowerCase();return !ids.has(String(r[15]))&&
    !relatedIds(r).some(id=>ids.has(id))&&!result.some(q=>relatedIds(q).includes(String(r[15])))&&
    (counts.get(company)||0)<perCompany&&(company!=='spacex'||(counts.get(company)||0)<quota.remaining);}
  function add(r){result.push(r);ids.add(String(r[15]));const key=String(r[4]).toLowerCase();counts.set(key,(counts.get(key)||0)+1);}
  for(const r of seed)if(result.length<limit&&compatible(r))add(r);
  // Estimate attainable capacity first so small queues use sensible rounding.
  const capacity=[];const capCounts=new Map();
  for(const r of candidates){const c=String(r[4]).toLowerCase();if((capCounts.get(c)||0)>=perCompany||capacity.some(q=>String(q[15])===String(r[15])||relatedIds(q).includes(String(r[15]))||relatedIds(r).includes(String(q[15])))||(c==='spacex'&&(capCounts.get(c)||0)>=quota.remaining))continue;capacity.push(r);capCounts.set(c,(capCounts.get(c)||0)+1);}
  const attainable=Math.min(limit,capacity.length),targetDefense=options.defenseSlots??Math.round(attainable*(policy?.defense||0));
  const share=attainable?targetDefense/attainable:0;
  function comparable(best,r){const applied=blockedOpportunityIds(rows,now);
    if(ready(best,now,applied)&&!ready(r,now,applied))return false;
    const band=x=>{const age=postingWindow(x,now).age;return age===0?0:age<=FRESH_PRIORITY_DAYS?1:2;};
    return band(r)<=band(best)&&Number(best[9])-Number(r[9])<=Number(settings.max_priority_gap??0)&&Number(best[7])-Number(r[7])<=Number(settings.max_role_fit_gap??0);
  }
  while(result.length<limit){
    const available=candidates.filter(compatible);if(!available.length)break;
    const best=available[0];let chosen=best;
    if(policy){
      const classified=result.filter(r=>industryInfo(r,options).group!=='uncertain');
      const defense=classified.filter(r=>industryInfo(r,options).group==='defense').length;
      const want=defense<Math.round((classified.length+1)*share)?'defense':'non_defense';
      const preferred=available.filter(r=>industryInfo(r,options).group===want&&comparable(best,r));
      if(preferred.length){chosen=preferred[0];
        if(want==='non_defense'){
          const non=classified.filter(r=>industryInfo(r,options).group==='non_defense');
          const deficit=r=>{const c=industryInfo(r,options).category;return (non.length+1)*(policy[c]||0)/Math.max(.001,1-policy.defense)-non.filter(q=>industryInfo(q,options).category===c).length;};
          preferred.sort((a,b)=>deficit(b)-deficit(a)||(industryInfo(b,options).features?.length||0)-(industryInfo(a,options).features?.length||0)||candidates.indexOf(a)-candidates.indexOf(b));chosen=preferred[0];
        }
      }
    }
    add(chosen);
  }
  return result.sort((a,b)=>candidates.indexOf(a)-candidates.indexOf(b));
}
function industrySummary(rows,options={}){
  const out={defense:0,non_defense:0,uncertain:0,categories:{}};
  for(const row of rows){const i=industryInfo(row,options);out[i.group==='defense'?'defense':i.group==='non_defense'?'non_defense':'uncertain']++;out.categories[i.category]=(out.categories[i.category]||0)+1;}return out;
}
function recentIndustryHistory(rows,options={}){
  const now=options.now||new Date(),days=options.selection?.daily_history_days||0,start=calendarShift(localDay(now),1-days);
  if(!days)return [];
  return rows.filter(r=>['Applied','Interviewing','Offer','Rejected','Withdrawn'].includes(r[0])&&calendarDate(r[1])>=start&&calendarDate(r[1])<=localDay(now)&&industryInfo(r,options).group!=='uncertain')
    .sort((a,b)=>calendarDate(b[1]).localeCompare(calendarDate(a[1]))||String(a[15]).localeCompare(String(b[15]))).slice(0,options.selection?.daily_history_limit||20);
}
function shortlist(rows, limit=5, perCompany=2, defenseIds=new Set(), defenseTarget, now=new Date(), options={}) {
  const applied = blockedOpportunityIds(rows,now);
  const quota=companyQuota(rows,'SpaceX',now);
  const candidates = rows.filter(r => ready(r, now, applied)&&(String(r[4]).toLowerCase()!=='spacex'||!quota.blocked)).sort((a,b)=>comparePriority(a,b,now));
  return selectIndustry(candidates,Math.min(5,limit),rows,{...options,now,perCompany,defenseIds});
}

function dailyModel(rows, previous={}, options={}) {
  const now=options.now||new Date();
  const day=options.day||localDay(now);
  const target=Math.min(5,options.target||3), perCompany=2;
  const applied=blockedOpportunityIds(rows,now);
  const quota=companyQuota(rows,'SpaceX',now);
  const allReady=rows.filter(r=>ready(r,now,applied)&&(String(r[4]).toLowerCase()!=='spacex'||!quota.blocked));
  const policy=industryPolicy(options);
  const history=recentIndustryHistory(rows,options),historic=industrySummary(history,options);
  const defenseSlots=policy?Math.max(0,Math.min(target,Math.round((history.length+target)*policy.defense)-historic.defense)):undefined;
  const previousIds=new Set(previous.day===day?(previous.ids||[]):[]);
  // Preserve same-day choices within their freshness band; new day-0/1–5 roles
  // can displace older assignments. Diversity follows actual recent submissions.
  const dailyCandidates=allReady.sort((a,b)=>{
    const band=r=>{const age=postingWindow(r,now).age;return age===0?0:age<=FRESH_PRIORITY_DAYS?1:2;};
    return band(a)-band(b)||Number(!previousIds.has(String(a[15])))-Number(!previousIds.has(String(b[15])))||comparePriority(a,b,now);
  });
  const selected=selectIndustry(dailyCandidates,target,rows,{...options,now,perCompany,defenseSlots});
  const candidates=queueCandidates(rows,now);
  const queue=selectIndustry(candidates,Math.min(24,options.queueLimit||24),rows,{...options,now,perCompany},selected);
  const fallback=selected.length?[]:queue.filter(r=>['Hold','Stretch'].includes(r[23])).slice(0,3);
  const ageExcluded=rows.filter(r=>r[0]==='Not Applied'&&r[33]!==false&&!postingWindow(r,now).eligible).length;
  const cause=queue.filter(r=>r[23]==='Hold'&&r[26]!=='Verified active').length ? 'Application-enabled verification is the main remaining blocker; automatic rechecks are prioritized.' : queue.some(r=>r[23]==='Stretch') ? 'Remaining recent roles have meaningful qualification gaps; no weak roles added to meet a quota.' : ageExcluded?'Only employer postings within '+MAX_POSTING_AGE_DAYS+' days with known dates qualify; old / unknown dates stay in Jobs.':'No suitable unapplied roles currently meet the evidence checks.';
  const newRoles=[],newSeen=new Set(selected.map(r=>String(r[15]))),newCounts=new Map();
  for(const r of queueCandidates(rows,now,true).filter(r=>postingWindow(r,now).age<=FRESH_PRIORITY_DAYS)){
    if(newRoles.length>=5)break;
    if(newSeen.has(String(r[15]))||relatedIds(r).some(id=>newSeen.has(id))||(newCounts.get(r[4])||0)>=2)continue;
    newRoles.push(r);newSeen.add(String(r[15]));newCounts.set(r[4],(newCounts.get(r[4])||0)+1);
  }
  const quotaReason=quota.blocked?'SpaceX paused: '+quota.count+' recorded submissions / '+quota.limit+' per 30 days. ':'';
  return {day,ids:selected.map(r=>String(r[15])),daily:selected,queue,fallback,newRoles,quota,industry:industrySummary(queue,options),industryHistory:historic,reason:selected.length<3?quotaReason+cause:''};
}

function todayFormula(){return '='+['Applied','Interviewing','Offer','Rejected','Withdrawn'].map(s=>'COUNTIFS(Jobs!B2:B,">="&TODAY(),Jobs!B2:B,"<"&TODAY()+1,Jobs!A2:A,"'+s+'")').join('+');}
function totalApplicationsFormula(){return '='+['Applied','Interviewing','Offer','Rejected','Withdrawn'].map(s=>statusFormula(s).slice(1)).join('+');}
function followupsFormula(){return '='+['Applied','Interviewing','Offer'].map(s=>'COUNTIFS(Jobs!C2:C,">0",Jobs!C2:C,"<="&TODAY(),Jobs!A2:A,"'+s+'")').join('+');}

function statusFormula(status) {
  if (!STATUSES.includes(status)) throw new Error('Unknown application status: ' + status);
  return '=COUNTIF(Jobs!A2:A,"' + status + '")';
}

function ensureView(ss, name, oldName) {
  let sh=ss.getSheetByName(name)||ss.getSheetByName(oldName);
  if(sh && sh.getName && sh.getName()!==name)sh.setName(name);
  return sh||ss.insertSheet(name);
}

function refreshDashboard(ss, rows=[], model={daily:[],reason:''}) {
  const sh=ensureView(ss,'Daily Dashboard','Dashboard');
  const generatedLayout=sh.getRange(1,1,70,12);
  if(generatedLayout.breakApart)generatedLayout.breakApart();
  sh.getRange(1,1,70,12).clearContent();
  sh.getRange(1,1).setValue('Daily Dashboard');
  sh.getRange(2,1).setValue('=IF(OR(NOW()-Settings!B3>1.5,LEFT(Settings!B5,14)<>"Sync succeeded"),"STALE / CHECK SYNC","Feed "&ROUND((NOW()-Settings!B3)*24,1)&"h old")&" | Collected "&TEXT(Settings!B3,"mmm d hh:mm")&" | Synced "&TEXT(Settings!B4,"mmm d hh:mm")&" | "&Settings!B40');
  sh.getRange(3,1).setValue('=HYPERLINK("#gid='+sh.getSheetId()+'&range=A42","Review matches by age and qualification ↓   •   Record in Jobs A:D   •   Defer in AI   •   Job search → Refresh dashboard")');
  sh.getRange(4,1,1,9).setValues([['Today completed',todayFormula(),'Total applications',totalApplicationsFormula(),'Interviewing',statusFormula('Interviewing'),'Offer',statusFormula('Offer'),'Indianapolis time']]);
  sh.getRange(5,1,1,9).setValues([['Rejected',statusFormula('Rejected'),'Applied',statusFormula('Applied'),'Follow-ups due',followupsFormula(),'Not Applied',statusFormula('Not Applied'),'Record in Jobs A:D']]);
  sh.getRange(6,1).setValue('=IFERROR("Source warning: "&TEXTJOIN(", ",TRUE,FILTER(Sources!A2:A1000,Sources!A2:A1000<>"",((Sources!B2:B1000<>"ok")+IFERROR(NOW()-Sources!E2:E1000>1.5,TRUE))>0)),"See Source Health for latest results")');
  sh.getRange(7,1).setValue(model.daily.length ? 'Applications for Today — '+model.daily.length+' Recommended. Employer postings within '+MAX_POSTING_AGE_DAYS+' days; original date required. '+(model.reason||'Default target three; menu offers up to five. May 2027 timing caveats remain.') : 'No verified recommendations. '+(model.reason||'Automatic checks pending.')+' Showing up to three recent candidates only, with explicit blockers.');
  sh.getRange(8,1,1,9).setValues([['Company','Job / employer link','Location','Priority / fit','Employer posted','Resume','Recommendation / uncertainty','Why this role','Record']]);
  const jobs=ss.getSheetByName('Jobs'), index=indexRows(rows);
  const track=r=>'=HYPERLINK("'+ss.getUrl()+'#gid='+jobs.getSheetId()+'&range=A'+index.get(String(r[15]))+'","Record / defer")';
  const link=r=>'=HYPERLINK("'+String(r[14]).replace(/"/g,'""')+'","'+String(r[5]).replace(/"/g,'""')+'")';
  const displayed=model.daily.length?model.daily:(model.fallback||[]);
  if(displayed.length)sh.getRange(9,1,displayed.length,9).setValues(displayed.map(r=>[
    textCell(r[4]),link(r),textCell(String(r[6]).length>100?'Multiple locations; see posting':r[6]),r[9]+' / '+r[7],r[20]||'Unknown',textCell(resumeLabel(r[31])),(model.daily.length?'Recommended — ':'Candidate only / '+r[23]+' — ')+textCell(r[24]),textCell(model.daily.length?r[25]:(r[28]||r[25])),track(r)]));
  sh.getRange(9,5,5,1).setNumberFormat('mmm d, yyyy');
  const quota=model.quota||companyQuota(rows,'SpaceX');
  sh.getRange(14,1).setValue('SpaceX: '+quota.count+' recorded submissions in 30 days; limit 10; '+quota.remaining+' slots remaining.'+(quota.blocked?' Paused. '+(quota.nextAvailable?'Next estimated slot: '+quota.nextAvailable+'. Employer portal controls exact timing.':'Application dates need reconciliation.'):'')+' Rejections / withdrawals still count.');
  sh.getRange(15,1).setValue('Recruiter actions and follow-ups — records and dates preserved');
  sh.getRange(16,1,1,9).setValues([['Company','Role','Employer posted','Status','Follow-up due','Notes / action','','','Record']]);
  const today=localDay();
  const due=rows.filter(r=>['Applied','Interviewing','Offer'].includes(r[0])&&calendarDate(r[2])&&calendarDate(r[2])<=today).sort((a,b)=>calendarDate(a[2]).localeCompare(calendarDate(b[2])));
  model.followupCount=Math.min(8,due.length);
  if(due.length)sh.getRange(17,1,Math.min(8,due.length),9).setValues(due.slice(0,8).map(r=>[textCell(r[4]),textCell(r[5]),r[20]||'Unknown',r[0],r[2],textCell(r[3]||'Review application / recruiter next step'),'','',track(r)]));
  else sh.getRange(17,1).setValue('No recorded follow-ups due.');
  sh.getRange(17,3,8,1).setNumberFormat('mmm d, yyyy');
  sh.getRange(17,4,8,1).setNumberFormat('@');
  sh.getRange(17,5,8,1).setNumberFormat('mmm d, yyyy');
  sh.getRange(26,1,1,4).setValues([['Verified active','=COUNTIF(Jobs!AA2:AA,"Verified active")','Unverified','=COUNTIF(Jobs!AA2:AA,"Unverified")']]);
  sh.getRange(27,1,1,4).setValues([['Stale checks','=COUNTIF(Jobs!AA2:AA,"Stale")','Confirmed closed','=COUNTIF(Jobs!AA2:AA,"Confirmed closed")']]);
  sh.getRange(28,1,1,8).setValues([['Recommended','=COUNTIF(Jobs!X2:X,"Recommended")','Stretch','=COUNTIF(Jobs!X2:X,"Stretch")','Hold','=COUNTIF(Jobs!X2:X,"Hold")','Duplicate','=COUNTIF(Jobs!X2:X,"Duplicate")']]);
  sh.getRange(31,1,1,4).setValues([['Not Interested',statusFormula('Not Interested'),'Withdrawn',statusFormula('Withdrawn')]]);
  sh.getRange(29,1).setValue('Resume categories are suggestions; no tailored resume is generated automatically. Open listings do not establish interview activity.');
  sh.getRange(33,1).setValue('New Roles — employer posted today or within 7 days');
  sh.getRange(34,1).setValue('Additional unapplied candidates; today\'s assigned roles are above. Stretch / Review and employer limits remain labeled. Dates come from the employer, never first seen.');
  sh.getRange(35,1,1,9).setValues([['Company','Job / employer link','Location','Age (days)','Employer posted','Resume','Decision / uncertainty','Why this role','Record']]);
  const fresh=model.newRoles||[];
  if(fresh.length)sh.getRange(36,1,fresh.length,9).setValues(fresh.map(r=>[textCell(r[4]),link(r),textCell(String(r[6]).length>100?'Multiple locations; see posting':r[6]),postingWindow(r).age,r[20],resumeLabel(r[31]),(model.feedFresh===false?'Needs Review — stale feed':String(r[4]).toLowerCase()==='spacex'&&quota.blocked?'Limit reached — watch only':queueLabel(r))+' | '+textCell(r[24]),textCell(r[25]),track(r)]));
  else sh.getRange(36,1).setValue('No additional suitable unapplied roles with verified employer publication dates in the last seven days. No older roles added here.');
  sh.getRange(36,5,5,1).setNumberFormat('mmm d, yyyy');
  let pos=42;
  for(const [name,items] of Object.entries(reviewGroups(rows,model))){
    const title=sh.getRange(pos++,1,1,9);
    sh.getRange(pos-1,1).setValue(name+(items.length?'':' • None'));
    if(title.mergeAcross)title.mergeAcross().setBackground('#16465a').setFontColor('white').setFontWeight('bold');
    if(!items.length)continue;
    const cells=sh.getRange(pos,1,items.length,9);
    cells.setValues(items.map(r=>[textCell(r[4]),link(r),textCell(String(r[6]).slice(0,80)),r[9],r[20]||'Unknown',resumeLabel(r[31]),textCell(evidenceLabel(r)),textCell(r[25]),track(r)]));
    sh.getRange(pos,5,items.length,1).setNumberFormat('mmm d, yyyy');
    if(sh.setRowHeights){cells.setWrap(true).setVerticalAlignment('middle');sh.setRowHeights(pos,items.length,99);}
    pos+=items.length;
  }
  if(sh.setFrozenRows)sh.setFrozenRows(8);
}

function refreshViews(options={}) {
  const ss=SpreadsheetApp.getActiveSpreadsheet(),jobs=ss.getSheetByName('Jobs');
  const rows=jobs.getLastRow()>1?jobs.getRange(2,1,jobs.getLastRow()-1,Math.min(38,jobs.getMaxColumns())).getValues():[];
  const props=PropertiesService.getDocumentProperties();
  refreshDuplicateVisibility(ss,rows,props);
  const previous=JSON.parse(props.getProperty('dailySelection')||'{}');
  if(!options.skipVerification)verifyUnapplied(ss,rows,loadChunks(props,'verificationHints'),8);
  const stamp=ss.getSheetByName('Settings').getRange('B3').getValue();
  const feedFresh=ageHours(stamp)<=36&&ageHours(stamp)>=-1&&!/^Sync failed/.test(ss.getSheetByName('Settings').getRange('B5').getValue());
  const day=localDay();
  const industry=JSON.parse(props.getProperty('industryPolicy')||'{}');
  const industries=new Map(loadChunks(props,'industryHints').map(j=>[j[0],{group:j[1],category:j[2],features:j[3]||[]}]));
  const model=dailyModel(rows,previous,{...industry,industries,day,target:props.getProperty('capacityDay')===day?5:Number(props.getProperty('dailyTarget'))||3,queueLimit:Number(props.getProperty('priorityQueueLimit'))||24,defenseIds:new Set(loadChunks(props,'defenseIds'))});
  model.feedFresh=feedFresh;
  const settings=ss.getSheetByName('Settings');
  const policy=industryPolicy(industry),mix=model.industry;
  settings.getRange('B21').setValue(policy?Math.round(policy.defense*100)+'% defense / '+Math.round((1-policy.defense)*100)+'% non-defense. Flexible selection among comparable qualified roles.':'Industry policy unavailable; ranking only.');
  settings.getRange('A38').setValue('Priority Queue industry mix');settings.getRange('B38').setValue(mix.defense+' defense / '+mix.non_defense+' non-defense / '+mix.uncertain+' uncertain. Unknown programs are not counted as non-defense.');
  settings.getRange('A39').setValue('Non-defense preferences');settings.getRange('B39').setValue(policy?Object.entries(policy).filter(([k])=>k!=='defense').map(([k,v])=>k.replace(/_/g,' ')+' '+Math.round(v*100)+'%').join('; '):'Policy unavailable');
  settings.getRange('A35').setValue('Fresh priority');settings.getRange('B35').setValue('Qualified roles: today first, days 1–7 next, older backlog last. Original employer dates only.');
  settings.getRange('A36').setValue('SpaceX application rule');settings.getRange('B36').setValue('10 submitted applications per rolling 30 days. Rejected / withdrawn count. Actual Jobs B dates; private to this Sheet.');
  settings.getRange('A37').setValue('SpaceX recorded usage');settings.getRange('B37').setValue(model.quota.count+'/10; '+model.quota.remaining+' slots'+(model.quota.blocked?'; paused; next estimated slot '+(model.quota.nextAvailable||'unknown — reconcile dates'):''));
  if(!feedFresh){model.daily=[];model.ids=[];model.fallback=model.queue.slice(0,3);model.reason='Feed is over 36 hours old or missing; wait for successful collection / sync.';}
  props.setProperty('dailySelection',JSON.stringify({day:model.day,ids:model.ids}));
  const view=ensureView(ss,'Priority Queue','Apply Next');
  const queueLayout=view.getRange(1,1,70,12);if(queueLayout.breakApart)queueLayout.breakApart();
  queueLayout.clearContent();
  view.getRange(1,1).setValue('Priority Queue');
  view.getRange(2,1).setValue(model.queue.length+' opportunities ('+model.industry.defense+' defense / '+model.industry.non_defense+' non-defense / '+model.industry.uncertain+' uncertain). Within '+MAX_POSTING_AGE_DAYS+' days; unknown dates withheld. Today = dashboard; Backlog = remaining work. Apply / Stretch / Needs Review; confirmed aliases share one representative.');
  view.getRange(3,1,1,QUEUE_HEADERS.length).setValues([QUEUE_HEADERS]);
  const index=indexRows(rows),assigned=new Set(model.ids),blocked=blockedOpportunityIds(rows);
  const values=model.queue.map(r=>[assigned.has(String(r[15]))?'Today':postingWindow(r).age<=7?'Fresh':postingWindow(r).age<=14?'Recent':'Backlog',feedFresh?queueLabel(r,new Date(),blocked):'Needs Review',textCell(r[4]),
    '=HYPERLINK("'+String(r[14]).replace(/"/g,'""')+'","'+String(r[5]).replace(/"/g,'""')+'")',textCell(String(r[6]).length>100?'Multiple US locations; see posting':r[6]),r[9],r[20]||'Unknown',textCell(r[10]+' | '+r[24]),
    textCell(evidenceLabel(r)+' | '+(r[30]||'')+' | '+(r[32] instanceof Date?r[32].toISOString():'Check pending')),textCell(resumeLabel(r[31])),textCell((industries.get(String(r[15]))?.category||'unknown')+' | '+r[25]+' | '+(r[23]==='Recommended'?'Confirm personal qualifications / authorization':r[24])),
    '=HYPERLINK("'+ss.getUrl()+'#gid='+jobs.getSheetId()+'&range=A'+index.get(String(r[15]))+'","Record / defer")']);
  if(values.length){view.getRange(4,1,values.length,12).setValues(values);view.getRange(4,7,values.length,1).setNumberFormat('mmm d, yyyy');}
  refreshDashboard(ss,rows,model);
  if(ss.setActiveSheet){const dashboard=ss.getSheetByName('Daily Dashboard');ss.setActiveSheet(dashboard);ss.moveActiveSheet(1);}
  formatViews(ss,model);
}

function formatViews(ss,model={daily:[]}) {
  for(const [name,widths] of [['Daily Dashboard',[105,225,110,75,95,110,190,185,100]],['Priority Queue',[85,115,125,280,145,75,110,270,255,130,260,115]]]){
    const sh=ss.getSheetByName(name);if(!sh||!sh.setColumnWidth)continue;
    widths.forEach((w,i)=>sh.setColumnWidth(i+1,w));
    sh.getRange(1,1,45,widths.length).setWrap(true).setVerticalAlignment('middle');
    sh.getRange(name==='Daily Dashboard'?8:3,1,1,widths.length).setFontWeight('bold').setBackground('#e8eaed');
    if(name==='Daily Dashboard'){
      sh.setRowHeights(1,35,26);sh.setRowHeight(4,64);sh.setRowHeight(5,52);
      sh.getRange(1,1).setFontSize(14).setFontWeight('bold');
      sh.getRange(16,1,1,9).setFontWeight('bold').setBackground('#e8eaed');
      for(const r of [1,2,3,6,7,15,29])sh.getRange(r,1,1,9).mergeAcross();
      for(let r=16;r<=24;r++)sh.getRange(r,6,1,3).mergeAcross();
      sh.setRowHeight(2,36);sh.setRowHeight(3,42);sh.setRowHeight(6,36);sh.setRowHeight(7,64);sh.setRowHeight(29,40);
      const n=model.daily.length||(model.fallback||[]).length;if(n)sh.setRowHeights(9,n,120);
      if(model.followupCount)sh.setRowHeights(17,model.followupCount,95);
      for(const r of [14,33,34])sh.getRange(r,1,1,9).mergeAcross();
      sh.setRowHeight(14,58);sh.setRowHeight(33,30);sh.setRowHeight(34,45);
      sh.getRange(35,1,1,9).setFontWeight('bold').setBackground('#e8eaed');
      if(model.newRoles?.length)sh.setRowHeights(36,model.newRoles.length,110);else {sh.getRange(36,1,1,9).mergeAcross();sh.setRowHeight(36,45);}
    }else {sh.getRange(1,1,1,12).mergeAcross();sh.getRange(2,1,1,12).mergeAcross();sh.setRowHeight(2,42);sh.setRowHeights(4,25,96);}
    if(sh.setHiddenGridlines)sh.setHiddenGridlines(true);
  }
}

function showFiveRecommendations(){PropertiesService.getDocumentProperties().setProperty('capacityDay',localDay());refreshViews();}

function installDailyTrigger() {
  // Only replace this script's sync trigger; never touch unrelated automations.
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='syncJobs').forEach(t=>ScriptApp.deleteTrigger(t));
  for(const hour of [15,22])ScriptApp.newTrigger('syncJobs').timeBased().everyDays(1).atHour(hour).inTimezone('Etc/UTC').create();
}

if (typeof module !== 'undefined') module.exports = {autoFields,validateFeed,indexRows,shortlist,textCell,statusFormula,HEADERS,STATUSES,QUEUE_HEADERS,ready,dailyModel,queueCandidates,ageHours,localDay,calendarDate,submittedToday,saveChunks,loadChunks,verifyHint,verifyUnapplied,DECISIONS,todayFormula,totalApplicationsFormula,queueLabel,resumeLabel,postingWindow,refreshDuplicateVisibility,companyQuota,comparePriority,selectIndustry,industryInfo,industrySummary,industryPolicy,recentIndustryHistory};


const BASELINE_TIME='2026-12-29T18:56:41+00:00';
const BASELINE_FAILURES={"abbott": [28, null], "blueorigin": [30, "2026-12-01T05:59:00+00:00"], "bose": [3, "2026-12-26T16:54:06+00:00"], "bostondynamics": [30, "2026-12-01T05:59:00+00:00"], "dexcom": [30, "2026-12-01T05:59:00+00:00"], "insulet": [28, null], "medtronic": [30, "2026-12-01T05:59:00+00:00"], "rtx": [91, null], "stryker": [33, "2026-12-01T04:57:09+00:00"], "symbotic": [1, "2026-12-28T21:35:41+00:00"]};
const LEGACY_PROVIDERS={"rtx": "workday", "andurilindustries": "greenhouse", "saronic": "ashby", "skydio": "ashby", "formlabs": "greenhouse", "rocketlab": "greenhouse", "shieldai": "lever", "dexterity": "lever", "sharkninjaoperatingllc": "greenhouse", "flyzipline": "greenhouse", "hadrian-automation": "ashby", "figureai": "greenhouse", "relativity": "greenhouse", "bostondynamics": "workday", "symbotic": "workday", "bose": "workday", "astranis": "greenhouse", "vast": "greenhouse", "spacex": "greenhouse", "alarmcom": "greenhouse", "axon": "greenhouse", "verkada": "greenhouse", "traegergrills": "greenhouse", "markforged": "greenhouse", "oura": "greenhouse", "noahmedical": "greenhouse", "penumbrainc": "lever", "ceribell": "greenhouse", "hinge-health": "ashby", "remedyrobotics": "ashby", "biointellisense": "lever", "catapultsports": "greenhouse", "Intuitive": "smartrecruiters", "medtronic": "workday", "stryker": "workday", "peloton": "greenhouse", "dexcom": "workday", "zoox": "lever", "blueorigin": "workday", "observable-space": "ashby", "radiant-industries": "ashby", "machindustries": "greenhouse", "abbott": "workday", "insulet": "workday", "agilityrobotics": "greenhouse"};

function sourceHealth(ss,feed){
  const sh=ss.getSheetByName('Source Health')||ss.insertSheet('Source Health');
  const header=['Employer','Provider','Health','Attempt • UTC','Last complete • UTC','Incomplete streak','Collected','Relevant','New qualified','Problem','Next step'];
  const providers={},complete=[];
  const rows=feed.source_status.map(s=>{
    const provider=s.provider||LEGACY_PROVIDERS[s.source]||'Unknown';
    const ok=s.status==='ok';
    if(!providers[provider])providers[provider]=[]; providers[provider].push(ok);
    const baseline=feed.generated_at===BASELINE_TIME?BASELINE_FAILURES[s.source]:null;
    const last=s.last_success||(ok?s.checked_at:baseline?.[1]);
    if(ok)complete.push(s.checked_at);
    const count=s.consecutive_failures??(ok?0:baseline?.[0]??'Unknown');
    return [s.company,provider,count>=3?'Sustained '+s.status:s.status,s.checked_at,last||'No recorded success',count,
      s.collected,s.matched,s.new_qualified??'Unknown',s.error||'',s.action||(ok?'None':'Check careers page and enable alerts')].map(textCell);
  });
  const outages=Object.keys(providers).filter(k=>!providers[k].some(Boolean));
  const summary=complete.length+'/'+rows.length+' complete'+(outages.length?' • Outage: '+outages.join(', '):'')+' • '+rows.filter(r=>r[5]>=3).length+' sustained gaps';
  sh.getRange(1,1,Math.max(rows.length+1,sh.getLastRow()),11).clearContent();
  sh.getRange(1,1,rows.length+1,11).setValues([header,...rows]);
  if(sh.setColumnWidth){
    sh.setFrozenRows(1);sh.setFrozenColumns(1);
    [160,115,145,205,205,110,85,85,95,300,255].forEach((w,i)=>sh.setColumnWidth(i+1,w));
    sh.getRange(1,1,1,11).setBackground('#15394b').setFontColor('white').setFontWeight('bold');
    sh.getRange(1,1,rows.length+1,11).setWrap(true).setVerticalAlignment('middle');
    if(rows.length){
      sh.setRowHeights(2,rows.length,58);
      sh.getRange(2,3,rows.length,1).setBackgrounds(rows.map(r=>[r[2]==='ok'?'#d9f2e6':'#ffe2c1']));
    }
  }
  const cfg=ss.getSheetByName('Settings');
  cfg.getRange(40,1,2,2).setValues([['Coverage',summary],['Latest successful source (UTC)',complete.sort().pop()||'None in this run']]);
  return complete.length;
}

function evidenceLabel(r,now=new Date()){
  const open=r[26]==='Verified active'&&ageHours(r[27],now)<=72;
  const state=r[26]==='Confirmed closed'?'Confirmed closed':open?'Confirmed open':r[16]==='Seen in latest search'?'Listed by employer':'Unconfirmed';
  const align=r[23]==='Recommended'?'Likely':r[23]==='Stretch'?'Stretch':'Needs review';
  const issue=[/electrical.specialist/i.test(r[12])?'Check ME degree fit':'',!open?(String(r[28]).match(/HTTP \d+/)?.[0]||'Check form'):'',/unresolved|not parsed/i.test(r[10])?'Check experience minimum':'',r[23]==='Hold'&&open?'Check requirements or related IDs':''].filter(Boolean);
  return [state,r[35]||align,(r[36]||'Low')+' confidence',...issue].join(' • ');
}

function reviewGroups(rows,model,now=new Date()){
  const groups={'Fresh strong matches • 0–7 days':[],'Recent • 8–14 days':[],'High-quality stretch':[],'Quick review • confirm details':[],'Older worthwhile • 15–45 days':[],'Unknown posting date • verify original date':[]};
  const keys=Object.keys(groups), blocked=blockedOpportunityIds(rows,now);
  const cap=companyQuota(rows,'SpaceX',now);
  const used=new Set();
  const candidates=rows.filter(r=>r[0]==='Not Applied'&&r[16]==='Seen in latest search');
  // Surface high-fit blocked forms even when their priority is below the queue cutoff.
  const blockedForms=candidates.filter(r=>/HTTP (403|429)/.test(r[28])&&Number(r[7])>=70)
    .sort((a,b)=>b[7]-a[7]||b[9]-a[9]);
  for(const r of [...blockedForms,...(model.queue||[]),...candidates.sort((a,b)=>b[9]-a[9])]){
    const id=String(r[15]),w=postingWindow(r,now);
    if(!id||used.has(id)||blocked.has(id)||r[0]!=='Not Applied'||!/^https:\/\//.test(r[14])||
       /^RTX$/i.test(r[4])||(/^SpaceX$/i.test(r[4])&&cap.blocked)||relatedIds(r).some(k=>blocked.has(k)||used.has(k))||
       /Exact requisition alias/.test(r[30])||!['Recommended','Stretch','Hold'].includes(r[23])||
       r[26]==='Confirmed closed'||r[16]!=='Seen in latest search'||(Number(r[7])<65&&!ready(r,now,blocked))||
       /manufacturing|technician|internship|\bintern\b|process engineer|production engineer|co-op/i.test(r[5])||
       /Deprioritized|Location review/.test(r[8])||w.age!==null&&(!w.eligible||!r[33]))continue;
    const i=w.age===null?5:!model.feedFresh||r[23]==='Hold'||r[26]!=='Verified active'||ageHours(r[27],now)>72?3:
      r[23]==='Stretch'?2:w.age<=7?0:w.age<=14?1:4;
    if(groups[keys[i]].length<3){groups[keys[i]].push(r);used.add(id);}
  }
  return groups;
}
