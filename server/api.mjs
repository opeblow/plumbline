import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, now, audit, ownedProject, deleteExpired } from './db.mjs';
import { emailIsConfigured, sendMagicLink } from './email.mjs';
import { analyzeBias, allowedGroqModels, extractLocalClaims, extractWithGroq, parseTranscript, redactTranscript, scoreHypothesis, verifyQuote } from './analysis.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const dist = resolve(root, 'dist');
const pendingKeys = new Map();
const sessionCreation = new Map();
const emailLinkRate = new Map();
const mime = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.json':'application/json; charset=utf-8' };
const weights = { Commitment:5, 'Past behavior':3, Preference:1, Compliment:.25 };
let processing = false;

function json(res, status, data, headers = {}) {
  res.writeHead(status, { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store', ...headers });
  res.end(JSON.stringify(data));
}
async function body(req) {
  const chunks=[]; let size=0;
  for await (const chunk of req) { size += chunk.length; if (size > 2_200_000) throw Object.assign(new Error('Request body exceeds the 2 MB limit.'),{status:413}); chunks.push(chunk); }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'),{status:400}); }
}
function owner(req) {
  const cookie=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('plumbline_session='));
  const token=cookie?.slice('plumbline_session='.length);
  if(!token||token.length<32) throw Object.assign(new Error('Start a browser guest session to continue.'),{status:401});
  const session=db.prepare('SELECT owner_id FROM guest_sessions WHERE session_hash=? AND expires_at>? AND revoked_at IS NULL').get(digest(token),now());
  if(!session)throw Object.assign(new Error('Your guest session expired. Start a new session.'),{status:401});
  return session.owner_id;
}
function projectOr404(id, user) {
  const p=ownedProject(id,user); if (!p) throw Object.assign(new Error('Project not found.'),{status:404}); return p;
}
function digest(value) { return createHash('sha256').update(value).digest('hex'); }
function statements() { return {
  getProject: db.prepare('SELECT * FROM projects WHERE id=? AND owner_id=? AND deleted_at IS NULL'),
  getHypotheses: db.prepare('SELECT * FROM hypotheses WHERE project_id=? ORDER BY ordinal'),
  getInterviews: db.prepare('SELECT id,label,status,created_at,updated_at,word_count,malformed_lines,redaction_count,analysis_mode,rejected_quotes FROM interviews WHERE project_id=? ORDER BY created_at DESC'),
  getClaims: db.prepare(`SELECT c.*, i.label AS interview_label, t.speaker, t.body AS source_turn, h.statement AS hypothesis
    FROM claims c JOIN interviews i ON i.id=c.interview_id JOIN turns t ON t.interview_id=c.interview_id AND t.idx=c.turn_idx
    JOIN hypotheses h ON h.id=c.hypothesis_id WHERE i.project_id=?
    ORDER BY CASE c.direction WHEN 'Contradicts' THEN 0 WHEN 'Supports' THEN 1 ELSE 2 END, c.weight DESC, c.created_at`),
}; }
function projectDetail(project) {
  const q=statements(), hypotheses=q.getHypotheses.all(project.id).map(h=>({
    id:h.id,ordinal:h.ordinal,statement:h.statement,prediction:h.prediction,confidence:h.confidence,
    locked:!!h.sealed_seq, sealed_seq:h.sealed_seq,
  }));
  const interviews=q.getInterviews.all(project.id);
  const claims=q.getClaims.all(project.id).map(c=>({
    id:c.id,interview_id:c.interview_id,interview_label:c.interview_label,hypothesis_id:c.hypothesis_id,hypothesis:c.hypothesis,
    turn_idx:c.turn_idx,speaker:c.speaker,quote:c.quote,quote_start:c.quote_start,quote_end:c.quote_end,
    label:c.label,kind:c.evidence_class,direction:c.direction,weight:c.weight,review:c.review_status,reason:c.review_reason,
  }));
  const scored=hypotheses.map(h=>({...h,score:scoreHypothesis(h,claims)}));
  const turns=db.prepare(`SELECT t.interview_id,t.idx,t.speaker,t.body,t.is_question,i.label FROM turns t JOIN interviews i ON i.id=t.interview_id JOIN projects p ON p.id=i.project_id WHERE p.id=? ORDER BY t.interview_id,t.idx`).all(project.id);
  const bias=analyzeBias(turns.map((t,index)=>({...t,idx:index+1,is_question:!!t.is_question})));
  const mapFlag=idx=>{const t=turns[idx-1];return t?{interview_id:t.interview_id,turn_idx:t.idx,label:t.label}:null;};
  const changeMind=db.prepare('SELECT change_mind FROM project_notes WHERE project_id=?').get(project.id)?.change_mind||'';
  const target=scored.filter(h=>!h.score.insufficient).sort((a,b)=>(b.score.upper-b.score.lower)-(a.score.upper-a.score.lower))[0]||scored[0]||null;
  const nextQuestion=target?{hypothesis_id:target.id,hypothesis:target.statement,gap:`${target.score.evidence_count} evidence claims across ${target.score.interview_count} interviews; posterior interval ${Math.round(target.score.lower*100)}–${Math.round(target.score.upper*100)}%. Test: ${target.prediction}`,question:`Walk me through the most recent time you experienced something like this: ${target.statement.replace(/[.?]+$/,'').toLocaleLowerCase()}. What was happening, what did you do, and what happened afterward?`,note:'Ask for a recent concrete example before describing a product.'}:null;
  return { id:project.id,name:project.name,is_sample:!!project.is_sample,created_at:project.created_at,updated_at:project.updated_at,
    retention_until:project.retention_until,sealed:!!project.sealed_at,seal_head:project.seal_head,seal_seq:project.seal_seq,
    hypotheses:scored,interviews,claims,turns,change_mind:changeMind,next_question:nextQuestion,
    bias_audit:{leading_turns:bias.leading_turns.map(mapFlag).filter(Boolean),pitch_turns:bias.pitch_turns.map(mapFlag).filter(Boolean),founder_word_ratio:bias.founder_word_ratio} };
}
function createProject(user,name,{sample=false}={}) {
  const id=randomUUID(), created=now(), expiry=new Date(Date.now()+30*86400000).toISOString();
  db.prepare('INSERT INTO projects(id,owner_id,name,created_at,updated_at,retention_until,is_sample) VALUES(?,?,?,?,?,?,?)')
    .run(id,user,name.trim().slice(0,100)||'Untitled discovery project',created,created,expiry,sample?1:0);
  return id;
}
function addHypotheses(projectId, hypotheses) {
  const insert=db.prepare('INSERT INTO hypotheses(id,project_id,ordinal,statement,prediction,confidence,created_at,sealed_seq) VALUES(?,?,?,?,?,?,?,NULL)');
  let ordinal=db.prepare('SELECT COALESCE(MAX(ordinal),0)+1 AS n FROM hypotheses WHERE project_id=?').get(projectId).n;
  for(const h of hypotheses) insert.run(h.id||randomUUID(),projectId,ordinal++,h.statement,h.prediction,h.confidence,now());
}
function sealProject(projectId) {
  const p=db.prepare('SELECT seal_head,seal_seq FROM projects WHERE id=?').get(projectId);
  const unsealed=db.prepare('SELECT id,ordinal,statement,prediction,confidence FROM hypotheses WHERE project_id=? AND sealed_seq IS NULL ORDER BY ordinal').all(projectId);
  if(!unsealed.length) throw Object.assign(new Error('Add at least one new hypothesis before sealing.'),{status:409});
  const seq=p.seal_seq+1, stamp=now(), payloadHash=digest(JSON.stringify(unsealed)), previous=p.seal_head||'0'.repeat(64);
  const entry=digest(`${previous}:${payloadHash}:${seq}:${stamp}`);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO hypothesis_commits(project_id,seq,payload_hash,prev_hash,entry_hash,created_at) VALUES(?,?,?,?,?,?)').run(projectId,seq,payloadHash,previous,entry,stamp);
    db.prepare('UPDATE hypotheses SET sealed_seq=? WHERE project_id=? AND sealed_seq IS NULL').run(seq,projectId);
    db.prepare('UPDATE projects SET seal_head=?,seal_seq=?,sealed_at=?,updated_at=? WHERE id=?').run(entry,seq,stamp,stamp,projectId);
    audit(projectId,'guest','hypotheses_sealed',`seq=${seq}; head=${entry}`);
    db.exec('COMMIT');
  } catch(e) { db.exec('ROLLBACK'); throw e; }
  return { seq,head:entry,created_at:stamp,count:unsealed.length };
}
function seedSample(user) {
  const exists=db.prepare('SELECT id FROM projects WHERE owner_id=? AND is_sample=1 AND deleted_at IS NULL').get(user);
  if(exists) return exists.id;
  const id=createProject(user,'Customer discovery · guided sample',{sample:true});
  const items=[
    {statement:'Founders struggle to make time for customer interviews.',prediction:'Founders describe an inconsistent discovery habit.',confidence:.72},
    {statement:'Customer insights disappear between discovery sessions.',prediction:'Founders mention lost or inaccessible interview notes.',confidence:.65},
    {statement:'Founders will make introductions to reach more customers.',prediction:'At least three founders offer a warm introduction.',confidence:.48},
  ].map(h=>({...h,id:randomUUID()}));
  addHypotheses(id,items); const seal=sealProject(id);
  const fixture=[
    {label:'Customer 04 · Founder',text:'Founder: Tell me about the last time a customer interview changed what you were building.\nCustomer 04: I set aside two hours every Friday to talk to customers. That is how we caught the onboarding issue.\nFounder: What happened after you found it?\nCustomer 04: I can introduce you to three founders who have the same problem.\nCustomer 02: I would pay for something like this if it saved me time.\nCustomer 07: Honestly, I still make product decisions from support tickets. We have not had time for formal interviews.\nCustomer 01: I keep interview notes in Notion, but they get buried after launch week.'},
    {label:'Customer 07 · B2B founder',text:'Interviewer: How do you learn what customers need?\nCustomer 07: We mostly react to support tickets. I have not had time for formal interviews this quarter.\nInterviewer: What did you do the last time a customer raised an issue?\nCustomer 07: I called them that afternoon and changed the onboarding checklist.\nCustomer 07: I would like a better way to keep the findings somewhere the team can find them.'},
    {label:'Customer 02 · Marketplace founder',text:'Interviewer: Tell me about customer conversations.\nCustomer 02: We talk to users after each release, but I do not write down what we learn.\nInterviewer: What happened the last time a finding changed the roadmap?\nCustomer 02: Last month three customers could not finish checkout, so we moved that fix ahead of two features.\nCustomer 02: I can introduce you to our product lead if that helps.'},
  ];
  for(const sample of fixture){
    const parsed=parseTranscript(sample.text), redacted=redactTranscript(sample.text), normalized=parseTranscript(redacted.redacted), iid=randomUUID(),stamp=now(),hash=digest(redacted.redacted);
    db.prepare(`INSERT INTO interviews(id,project_id,idempotency_key,label,redacted_text,content_hash,status,created_at,updated_at,word_count,malformed_lines,redaction_count,analysis_mode,rejected_quotes)
      VALUES(?,?,?,?,?,?,'complete',?,?,?,?,?,'bundled sample',0)`).run(iid,id,`seed:${iid}`,sample.label,redacted.redacted,hash,stamp,stamp,redacted.redacted.split(/\s+/).length,parsed.malformed,redacted.count);
    const addTurn=db.prepare('INSERT INTO turns(interview_id,idx,speaker,body,is_question) VALUES(?,?,?,?,?)');
    for(const t of normalized.turns)addTurn.run(iid,t.idx,t.speaker,t.body,t.is_question?1:0);
    const proposed=extractLocalClaims(normalized.turns,items);
    const addClaim=db.prepare(`INSERT INTO claims(id,interview_id,hypothesis_id,turn_idx,quote,label,evidence_class,direction,weight,review_status,quote_start,quote_end,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`);
    for(const c of proposed){const verified=verifyQuote(normalized.turns,c.quote,c.turn_idx);if(verified)addClaim.run(randomUUID(),iid,c.hypothesis_id,c.turn_idx,verified.quote,c.label,c.evidence_class,c.direction,weights[c.evidence_class],verified.start,verified.end,now());}
  }
  audit(id,user,'sample_project_created','Illustrative sample data; not a customer study.');
  return id;
}
function parseTurnsFor(interviewId) { return db.prepare('SELECT idx,speaker,body,is_question FROM turns WHERE interview_id=? ORDER BY idx').all(interviewId).map(t=>({...t,idx:t.idx,is_question:!!t.is_question})); }
async function runJob(job) {
  const interview=db.prepare('SELECT * FROM interviews WHERE id=?').get(job.interview_id);
  const hypotheses=db.prepare('SELECT * FROM hypotheses WHERE project_id=? AND sealed_seq IS NOT NULL ORDER BY ordinal').all(job.project_id);
  if(!interview||!hypotheses.length) throw new Error('The interview or sealed hypotheses could not be loaded.');
  const setStage=stage=>db.prepare('UPDATE jobs SET stage=? WHERE id=?').run(stage,job.id);
  db.prepare("UPDATE interviews SET status='processing',updated_at=? WHERE id=?").run(now(),interview.id);
  let proposed=[],mode='local rules',usage={},model='local-evidence-rules-v1',lastError='';
  const turns=parseTurnsFor(interview.id);
  try {
    setStage('extracting');
    const key=pendingKeys.get(job.id);
    if(key){
      const result=await extractWithGroq(turns,hypotheses,key);
      proposed=result.claims; usage=result.usage; model=result.model; mode='Groq open-weight · BYOK';
    } else proposed=extractLocalClaims(turns,hypotheses);
  } catch(e) { lastError=String(e.message||e).slice(0,240); proposed=extractLocalClaims(turns,hypotheses); mode='local rules · provider fallback'; }
  finally { pendingKeys.delete(job.id); }
  setStage('verifying');
  const allowed=new Map(hypotheses.map(h=>[h.id,h])), verified=[];
  for(const candidate of proposed){
    if(!allowed.has(candidate.hypothesis_id))continue;
    const match=verifyQuote(turns,candidate.quote,candidate.turn_idx); if(!match)continue;
    const evidenceClass=Object.hasOwn(weights,candidate.evidence_class)?candidate.evidence_class:'Past behavior';
    const direction=['Supports','Contradicts','Neutral'].includes(candidate.direction)?candidate.direction:'Neutral';
    verified.push({candidate,match,evidenceClass,direction,weight:weights[evidenceClass]});
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM claims WHERE interview_id=?').run(interview.id);
    const insert=db.prepare(`INSERT INTO claims(id,interview_id,hypothesis_id,turn_idx,quote,label,evidence_class,direction,weight,review_status,quote_start,quote_end,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?,?)`);
    for(const v of verified)insert.run(randomUUID(),interview.id,v.candidate.hypothesis_id,v.match.turn.idx,v.match.quote,String(v.candidate.label||'Interview evidence').slice(0,240),v.evidenceClass,v.direction,v.weight,v.match.start,v.match.end,now());
    db.prepare("UPDATE interviews SET status='complete',updated_at=?,analysis_mode=?,rejected_quotes=? WHERE id=?").run(now(),mode,Math.max(0,proposed.length-verified.length),interview.id);
    db.prepare("UPDATE jobs SET status='complete',stage='complete',last_error=? WHERE id=?").run(lastError,job.id);
    if(mode.startsWith('Groq'))db.prepare('INSERT INTO llm_calls(interview_id,provider,model,tokens_in,tokens_out,created_at) VALUES(?,?,?,?,?,?)').run(interview.id,'Groq',model,usage.prompt_tokens||0,usage.completion_tokens||0,now());
    audit(job.project_id,'worker','interview_analyzed',`interview=${interview.id}; mode=${mode}; claims=${verified.length}; rejected=${proposed.length-verified.length}`);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
}
async function workQueue() {
  if(processing)return; processing=true;
  try {
    const job=db.prepare("SELECT * FROM jobs WHERE status='queued' AND run_at<=? ORDER BY run_at LIMIT 1").get(now());
    if(!job)return;
    db.prepare("UPDATE jobs SET status='running',attempts=attempts+1,stage='starting' WHERE id=? AND status='queued'").run(job.id);
    try{await runJob(job);}
    catch(e){const attempts=job.attempts+1;if(attempts>=5){db.prepare("UPDATE jobs SET status='dead',stage='failed',last_error=? WHERE id=?").run(String(e.message||e).slice(0,500),job.id);db.prepare("UPDATE interviews SET status='failed',updated_at=? WHERE id=?").run(now(),job.interview_id);}
      else {const delay=Math.min(30000,500*Math.pow(2,attempts))*(.5+Math.random());db.prepare("UPDATE jobs SET status='queued',stage='retrying',run_at=?,last_error=? WHERE id=?").run(new Date(Date.now()+delay).toISOString(),String(e.message||e).slice(0,500),job.id);db.prepare("UPDATE interviews SET status='queued',updated_at=? WHERE id=?").run(now(),job.interview_id);}}
  }finally{processing=false;}
}
setInterval(()=>{workQueue().catch(()=>{});},250).unref();
setInterval(()=>{try{deleteExpired();}catch{}},60*60*1000).unref();
setInterval(()=>{const cutoff=Date.now()-15*60*1000;for(const [key,value] of emailLinkRate)if(value.at<cutoff)emailLinkRate.delete(key);},15*60*1000).unref();
db.prepare("UPDATE jobs SET status='queued',stage='resuming' WHERE status='running'").run();

export async function handleApi(req,res,url) {
  try {
    deleteExpired();
    const method=req.method||'GET', path=url.pathname;
    if(path==='/api/health'&&method==='GET')return json(res,200,{ok:true,storage:'sqlite',models:[...allowedGroqModels]});
    if(path==='/api/session'&&method==='GET'){
      try{const user=owner(req),session=db.prepare('SELECT expires_at FROM guest_sessions WHERE owner_id=? AND revoked_at IS NULL').get(user),account=db.prepare('SELECT email FROM users WHERE owner_id=?').get(user);return json(res,200,{guest:!account,email:account?.email,expires_at:session?.expires_at});}
      catch{return json(res,200,{guest:false});}
    }
    if(path==='/api/session'&&method==='POST'){
      const address=String(req.socket.remoteAddress||'local'),entry=sessionCreation.get(address)||{at:Date.now(),count:0};
      if(Date.now()-entry.at>600000){entry.at=Date.now();entry.count=0;}if(entry.count>=30)return json(res,429,{error:'Guest session limit reached. Try again later.'},{'retry-after':'600'});entry.count++;sessionCreation.set(address,entry);
      const token=randomBytes(32).toString('base64url'),user=randomUUID(),stamp=now(),expires=new Date(Date.now()+30*86400000).toISOString();
      db.prepare('INSERT INTO guest_sessions(session_hash,owner_id,created_at,expires_at) VALUES(?,?,?,?)').run(digest(token),user,stamp,expires);
      const secure=process.env.NODE_ENV==='production'?'; Secure':'';
      return json(res,201,{guest:true,expires_at:expires},{'set-cookie':`plumbline_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`});
    }
    if(path==='/api/auth/magic-link'&&method==='POST'){
      const guestOwner=owner(req),input=await body(req),email=String(input.email||'').trim().toLowerCase();
      if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return json(res,422,{error:'Enter a valid email address.'});
      if(!emailIsConfigured())return json(res,503,{error:'Email sign-in is not configured on this server. Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, and APP_ORIGIN, or continue as a guest.'});
      const address=String(req.socket.remoteAddress||'local'),rateKey=digest(`${address}:${email}`),ipKey=digest(`${address}:all`),stampMs=Date.now();
      const ipRate=emailLinkRate.get(ipKey)||{at:stampMs,count:0};if(stampMs-ipRate.at>15*60*1000){ipRate.at=stampMs;ipRate.count=0;}
      if(ipRate.count>=20)return json(res,429,{error:'Too many sign-in links requested from this network. Try again in 15 minutes.'},{'retry-after':'900'});ipRate.count++;emailLinkRate.set(ipKey,ipRate);
      const rate=emailLinkRate.get(rateKey)||{at:stampMs,count:0};if(stampMs-rate.at>15*60*1000){rate.at=stampMs;rate.count=0;}
      if(rate.count>=5)return json(res,429,{error:'Too many sign-in links requested for this address. Try again in 15 minutes.'},{'retry-after':'900'});rate.count++;emailLinkRate.set(rateKey,rate);
      const existing=db.prepare('SELECT owner_id FROM users WHERE email=?').get(email),target=existing?.owner_id||randomUUID(),token=randomBytes(32).toString('base64url'),stamp=now(),expires=new Date(Date.now()+15*60*1000).toISOString();
      db.prepare('INSERT INTO magic_links(token_hash,owner_id,guest_owner_id,email,created_at,expires_at) VALUES(?,?,?,?,?,?)').run(digest(token),target,guestOwner,email,stamp,expires);
      try{await sendMagicLink(email,token);return json(res,202,{sent:true,message:'A one-time sign-in link is on its way. It expires in 15 minutes.'});}
      catch(e){db.prepare('DELETE FROM magic_links WHERE token_hash=?').run(digest(token));process.stderr.write(`${JSON.stringify({level:'error',event:'magic_link_delivery_failed',reason:String(e.message||'unknown').slice(0,160)})}\n`);return json(res,503,{error:'The sign-in email could not be sent. Check server mail configuration and try again.'});}
    }
    if(path==='/api/auth/verify'&&method==='GET'){
      const token=String(url.searchParams.get('token')||'');if(token.length<32||token.length>100)return json(res,400,{error:'This sign-in link is invalid.'});
      const tokenHash=digest(token),link=db.prepare('SELECT * FROM magic_links WHERE token_hash=? AND used_at IS NULL AND expires_at>?').get(tokenHash,now());
      if(!link)return json(res,410,{error:'This sign-in link has expired or was already used. Request a new one.'});
      const secure=process.env.NODE_ENV==='production'?'; Secure':'';
      db.exec('BEGIN IMMEDIATE');
      try{
        const existing=db.prepare('SELECT owner_id FROM users WHERE email=?').get(link.email),target=existing?.owner_id||link.owner_id,stamp=now();
        if(!existing)db.prepare('INSERT INTO users(owner_id,email,verified_at,created_at) VALUES(?,?,?,?)').run(target,link.email,stamp,stamp);
        if(link.guest_owner_id!==target)db.prepare('UPDATE projects SET owner_id=?,updated_at=? WHERE owner_id=?').run(target,stamp,link.guest_owner_id);
        db.prepare('UPDATE guest_sessions SET revoked_at=? WHERE owner_id IN (?,?) AND revoked_at IS NULL').run(stamp,link.guest_owner_id,target);
        const sessionToken=randomBytes(32).toString('base64url'),sessionExpiry=new Date(Date.now()+30*86400000).toISOString();
        db.prepare('INSERT INTO guest_sessions(session_hash,owner_id,created_at,expires_at) VALUES(?,?,?,?)').run(digest(sessionToken),target,stamp,sessionExpiry);
        db.prepare('UPDATE magic_links SET used_at=? WHERE token_hash=?').run(stamp,tokenHash);
        for(const item of db.prepare('SELECT id FROM projects WHERE owner_id=? AND deleted_at IS NULL').all(target))audit(item.id,target,'email_sign_in','Email magic-link sign-in completed.');
        db.exec('COMMIT');
        res.writeHead(303,{'location':process.env.APP_ORIGIN||'/', 'cache-control':'no-store','referrer-policy':'no-referrer','set-cookie':`plumbline_session=${sessionToken}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`});return res.end();
      }catch(e){db.exec('ROLLBACK');throw e;}
    }
    const user=owner(req);
    if(path==='/api/session'&&method==='DELETE'){
      db.prepare('UPDATE guest_sessions SET revoked_at=? WHERE owner_id=?').run(now(),user);
      res.writeHead(204,{'set-cookie':'plumbline_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'});return res.end();
    }
    if(path==='/api/transcripts/preview'&&method==='POST'){
      const input=await body(req),result=redactTranscript(String(input.text||'')),parsed=parseTranscript(result.redacted);
      return json(res,200,{redacted_text:result.redacted,redactions:result.count,turns:parsed.turns,malformed_lines:parsed.malformed,words:result.redacted.split(/\s+/).filter(Boolean).length});
    }
    if(path==='/api/projects'&&method==='GET'){
      const rows=db.prepare('SELECT p.*, (SELECT COUNT(*) FROM interviews i WHERE i.project_id=p.id) AS interview_count, (SELECT COUNT(*) FROM claims c JOIN interviews i ON i.id=c.interview_id WHERE i.project_id=p.id) AS claim_count FROM projects p WHERE owner_id=? AND deleted_at IS NULL ORDER BY is_sample DESC,updated_at DESC').all(user);
      return json(res,200,{projects:rows.map(p=>({id:p.id,name:p.name,is_sample:!!p.is_sample,created_at:p.created_at,updated_at:p.updated_at,retention_until:p.retention_until,interview_count:p.interview_count,claim_count:p.claim_count,sealed:!!p.sealed_at}))});
    }
    if(path==='/api/projects'&&method==='POST'){
      const input=await body(req); if(typeof input.name!=='string'||!input.name.trim())return json(res,422,{error:'Project name is required.'});
      const id=createProject(user,input.name); audit(id,user,'project_created'); return json(res,201,{project:projectDetail(projectOr404(id,user))},{location:`/api/projects/${id}`});
    }
    if(path==='/api/projects/sample'&&method==='POST'){
      const id=seedSample(user);return json(res,201,{project:projectDetail(projectOr404(id,user))});
    }
    const projectMatch=path.match(/^\/api\/projects\/([a-f0-9-]{36})(?:\/(.*))?$/i);
    if(projectMatch){
      const [,projectId,resource='']=projectMatch; const project=projectOr404(projectId,user);
      if(!resource&&method==='GET')return json(res,200,{project:projectDetail(project)});
      if(!resource&&method==='DELETE'){
        audit(projectId,user,'project_deleted'); db.prepare('DELETE FROM projects WHERE id=? AND owner_id=?').run(projectId,user);res.writeHead(204);return res.end();
      }
      if(resource==='hypotheses'&&method==='POST'){
        const input=await body(req);const rows=Array.isArray(input.hypotheses)?input.hypotheses:[input];
        if(!rows.length||rows.length>30)return json(res,422,{error:'Add between one and 30 hypotheses.'});
        for(const h of rows)if(typeof h.statement!=='string'||!h.statement.trim()||h.statement.length>500||typeof h.prediction!=='string'||!h.prediction.trim()||h.prediction.length>500||!Number.isFinite(h.confidence)||h.confidence<0||h.confidence>1)return json(res,422,{error:'Each hypothesis needs a statement, predicted outcome, and confidence from 0 to 1.'});
        addHypotheses(projectId,rows);db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(now(),projectId);audit(projectId,user,'hypothesis_added',`count=${rows.length}`);return json(res,201,{project:projectDetail(projectOr404(projectId,user))});
      }
      if(resource==='seal'&&method==='POST'){
        try{return json(res,200,{seal:sealProject(projectId),project:projectDetail(projectOr404(projectId,user))});}
        catch(e){if(e.status===409)return json(res,409,{error:e.message});throw e;}
      }
      if(resource==='interviews'&&method==='POST'){
        if(!project.sealed_at)return json(res,409,{error:'Seal at least one hypothesis before uploading interview evidence.'});
        if(db.prepare('SELECT COUNT(*) AS n FROM hypotheses WHERE project_id=? AND sealed_seq IS NULL').get(projectId).n>0)return json(res,409,{error:'Seal the latest hypotheses before uploading interview evidence.'});
        const input=await body(req); if(input.consent!==true)return json(res,422,{error:'Confirm that participants consented to this analysis.'});
        const label=String(input.label||'Interview').trim().slice(0,120)||'Interview',raw=String(input.text||'');
        if(!raw.trim())return json(res,422,{error:'Transcript text is required.'});
        const key=String(req.headers['idempotency-key']||input.idempotency_key||randomUUID()).slice(0,128);
        const duplicate=db.prepare('SELECT * FROM interviews WHERE project_id=? AND idempotency_key=?').get(projectId,key);
        if(duplicate){const job=db.prepare('SELECT id FROM jobs WHERE interview_id=?').get(duplicate.id);return json(res,202,{interview:duplicate,job_id:job?.id,duplicate:true});}
        const redacted=redactTranscript(raw),parsed=parseTranscript(redacted.redacted),contentHash=digest(redacted.redacted),interviewId=randomUUID(),jobId=randomUUID(),stamp=now();
        db.exec('BEGIN IMMEDIATE');
        try{
          db.prepare(`INSERT INTO interviews(id,project_id,idempotency_key,label,redacted_text,content_hash,status,created_at,updated_at,word_count,malformed_lines,redaction_count,analysis_mode,rejected_quotes) VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?,'pending',0)`).run(interviewId,projectId,key,label,redacted.redacted,contentHash,stamp,stamp,redacted.redacted.split(/\s+/).filter(Boolean).length,parsed.malformed,redacted.count);
          const addTurn=db.prepare('INSERT INTO turns(interview_id,idx,speaker,body,is_question) VALUES(?,?,?,?,?)');for(const t of parsed.turns)addTurn.run(interviewId,t.idx,t.speaker,t.body,t.is_question?1:0);
          db.prepare("INSERT INTO jobs(id,project_id,interview_id,idempotency_key,status,attempts,run_at,stage) VALUES(?,?,?,?,'queued',0,?,'queued')").run(jobId,projectId,interviewId,`${projectId}:${key}`,stamp);
          db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(stamp,projectId);audit(projectId,user,'interview_uploaded',`interview=${interviewId}; redactions=${redacted.count}; malformed=${parsed.malformed}`);db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        const providerKey=req.headers['x-groq-api-key'];if(typeof providerKey==='string'&&providerKey.length<300)pendingKeys.set(jobId,providerKey);
        return json(res,202,{interview:{id:interviewId,label,status:'queued',redactions:redacted.count,malformed_lines:parsed.malformed,word_count:redacted.redacted.split(/\s+/).filter(Boolean).length},job_id:jobId},{location:`/api/jobs/${jobId}`});
      }
      if(resource==='memo'&&method==='GET'){
        const detail=projectDetail(project),pending=detail.claims.filter(c=>c.direction==='Contradicts'&&c.review==='pending');
        if(pending.length)return json(res,409,{error:'Review or dispute every contradiction before exporting.',pending:pending.length});
        return json(res,200,{markdown:makeMemo(detail)});
      }
      if(resource==='mind'&&method==='POST'){
        const input=await body(req),value=String(input.change_mind||'').trim();
        if(value.length>2000)return json(res,422,{error:'Keep this note under 2,000 characters.'});
        db.prepare(`INSERT INTO project_notes(project_id,change_mind,updated_at) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET change_mind=excluded.change_mind,updated_at=excluded.updated_at`).run(projectId,value,now());
        db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(now(),projectId);audit(projectId,user,'change_mind_updated',`characters=${value.length}`);return json(res,200,{change_mind:value});
      }
      if(resource==='audit'&&method==='GET')return json(res,200,{events:db.prepare('SELECT actor,action,detail,created_at FROM audit_log WHERE project_id=? ORDER BY created_at DESC').all(projectId)});
      if(resource==='disclosure'&&method==='GET'){
        return json(res,200,{calls:db.prepare('SELECT l.provider,l.model,l.tokens_in,l.tokens_out,l.created_at FROM llm_calls l JOIN interviews i ON i.id=l.interview_id WHERE i.project_id=? ORDER BY l.created_at').all(projectId)});
      }
    }
    const jobMatch=path.match(/^\/api\/jobs\/([a-f0-9-]{36})(?:\/events)?$/i);
    if(jobMatch){const jobId=jobMatch[1];const job=db.prepare('SELECT j.*,p.owner_id,i.status AS interview_status FROM jobs j JOIN projects p ON p.id=j.project_id JOIN interviews i ON i.id=j.interview_id WHERE j.id=? AND p.owner_id=? AND p.deleted_at IS NULL').get(jobId,user);if(!job)return json(res,404,{error:'Job not found.'});
      if(path.endsWith('/events')&&method==='GET'){
        res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache, no-transform','connection':'keep-alive'});res.write('retry: 1200\n\n');
        let alive=true,last='';const send=()=>{if(!alive)return;const cur=db.prepare('SELECT status,stage,attempts,last_error FROM jobs WHERE id=?').get(jobId);if(!cur){res.end();return;}const data=JSON.stringify({job_id:jobId,...cur});if(data!==last){res.write(`event: progress\ndata: ${data}\n\n`);last=data;}if(['complete','dead'].includes(cur.status)){alive=false;res.end();}};
        send();const timer=setInterval(send,600);req.on('close',()=>{alive=false;clearInterval(timer);});return;
      }
      if(method==='GET')return json(res,200,{id:job.id,status:job.status,stage:job.stage,attempts:job.attempts,last_error:job.last_error,interview_status:job.interview_status});
    }
    const reviewMatch=path.match(/^\/api\/claims\/([a-f0-9-]{36})\/review$/i);
    if(reviewMatch&&method==='POST'){
      const input=await body(req),claimId=reviewMatch[1],claim=db.prepare(`SELECT c.*,i.project_id,p.owner_id FROM claims c JOIN interviews i ON i.id=c.interview_id JOIN projects p ON p.id=i.project_id WHERE c.id=? AND p.owner_id=? AND p.deleted_at IS NULL`).get(claimId,user);
      if(!claim)return json(res,404,{error:'Evidence claim not found.'});if(!['accepted','disputed'].includes(input.status))return json(res,422,{error:'Choose accept or dispute.'});
      const reason=String(input.reason||'').trim();if(input.status==='disputed'&&reason.length<10)return json(res,422,{error:'A dispute reason must contain at least 10 characters.'});
      db.prepare('UPDATE claims SET review_status=?,review_reason=? WHERE id=?').run(input.status, input.status==='disputed'?reason:null,claimId);db.prepare('UPDATE projects SET updated_at=? WHERE id=?').run(now(),claim.project_id);audit(claim.project_id,user,'claim_reviewed',`claim=${claimId}; status=${input.status}; reason_chars=${reason.length}`);return json(res,200,{ok:true});
    }
    return json(res,404,{error:'Route not found.'});
  }catch(e){if(!e.status||e.status>=500)process.stderr.write(`${JSON.stringify({level:'error',route:url.pathname,error:String(e.message||'unknown').slice(0,240)})}\n`);return json(res,e.status||500,{error:e.status?e.message:'The request could not be completed.'});}
}

function makeMemo(project){
  const hypotheses=project.hypotheses.map((h,i)=>`### ${i+1}. ${h.statement}\n\n**Prediction:** ${h.prediction}  \n**Prior confidence:** ${Math.round(h.confidence*100)}%  \n**Posterior:** ${Math.round(h.score.mean*100)}% (95% credible interval ${Math.round(h.score.lower*100)}–${Math.round(h.score.upper*100)}%) · ${h.score.evidence_count} claims across ${h.score.interview_count} interviews\n\n${h.score.insufficient?'Insufficient evidence for a directional conclusion.':'Evidence remains exploratory; review the source claims below.'}`).join('\n\n');
  const claims=project.claims.map(c=>`- **${c.direction} · ${c.kind} (${c.weight}×)** — ${c.label}\n  > “${c.quote}”\n  — ${c.interview_label}, turn ${c.turn_idx}; ${c.review}${c.reason?`: ${c.reason}`:''}`).join('\n');
  const contradictions=project.claims.filter(c=>c.direction==='Contradicts').map(c=>`- ${c.review==='disputed'?'Founder dispute':'Reviewed'}: “${c.quote}”${c.reason?` — ${c.reason}`:''}`).join('\n')||'No contradictions found in the analyzed interviews.';
  const audit=`Leading-question turns: ${project.bias_audit.leading_turns.length}. Pitch turns: ${project.bias_audit.pitch_turns.length}. Founder word ratio estimate: ${project.bias_audit.founder_word_ratio}%.`;
  return `# Decision memo: ${project.name}\n\nGenerated ${new Date().toLocaleDateString('en-US',{dateStyle:'long'})}. This memo presents evidence and uncertainty; it does not recommend a pivot or persistence.\n\n## What we set out to learn\n\n${hypotheses||'No hypotheses recorded.'}\n\n## Evidence ledger\n\n${claims||'No verified claims are available.'}\n\n## Contradictions and founder review\n\n${contradictions}\n\n## Interviewer bias audit\n\n${audit}\n\n## What would change my mind\n\n${project.change_mind||'No founder note recorded. Add a specific, observable result that would change the current view, then test it in a future interview.'}\n\n---\n\nEvidence classes and weights are fixed rules. Quotes appear only after transcript verification. Small samples have wide uncertainty. The interviewee’s statements cannot be independently verified. This tool is not for legal, medical, or hiring decisions.`;
}

export function handler(req,res){
  const url=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);
  if(url.pathname.startsWith('/api/')){handleApi(req,res,url);return;}
  if(req.method!=='GET'&&req.method!=='HEAD'){json(res,405,{error:'Method not allowed.'});return;}
  const requested=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1));
  const target=resolve(dist,requested);
  if(!target.startsWith(dist+sep)&&target!==dist){json(res,400,{error:'Invalid path.'});return;}
  const file=existsSync(target)?target:resolve(dist,'index.html');
  if(!existsSync(file)){json(res,503,{error:'Frontend is not built. Run npm run build first.'});return;}
  res.writeHead(200,{'content-type':mime[extname(file)]||'application/octet-stream','cache-control':file.endsWith('index.html')?'no-cache':'public, max-age=31536000, immutable'});
  if(req.method==='HEAD')res.end();else createReadStream(file).pipe(res);
}

