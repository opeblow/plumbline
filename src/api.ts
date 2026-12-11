export type Direction = 'Supports' | 'Contradicts' | 'Neutral';
export type EvidenceClass = 'Commitment' | 'Past behavior' | 'Preference' | 'Compliment';
export type Hypothesis = { id:string; ordinal:number; statement:string; prediction:string; confidence:number; locked:boolean; sealed_seq:number|null; score:{mean:number;lower:number;upper:number;evidence_count:number;interview_count:number;insufficient:boolean} };
export type Interview = {id:string;label:string;status:string;created_at:string;updated_at:string;word_count:number;malformed_lines:number;redaction_count:number;analysis_mode:string;rejected_quotes:number};
export type Claim = {id:string;interview_id:string;interview_label:string;hypothesis_id:string;hypothesis:string;turn_idx:number;speaker:string;quote:string;quote_start:number;quote_end:number;label:string;kind:EvidenceClass;direction:Direction;weight:number;review:'pending'|'accepted'|'disputed';reason:string|null};
export type Turn = {interview_id:string;idx:number;speaker:string;body:string;is_question:boolean;label:string};
export type Project = {id:string;name:string;is_sample:boolean;created_at:string;updated_at:string;retention_until:string;sealed:boolean;seal_head:string;seal_seq:number;change_mind:string;next_question:{hypothesis_id:string;hypothesis:string;gap:string;question:string;note:string}|null;hypotheses:Hypothesis[];interviews:Interview[];claims:Claim[];turns:Turn[];bias_audit:{leading_turns:{interview_id:string;turn_idx:number;label:string}[];pitch_turns:{interview_id:string;turn_idx:number;label:string}[];founder_word_ratio:number}};
export type ProjectCard = Pick<Project,'id'|'name'|'is_sample'|'created_at'|'updated_at'|'retention_until'|'sealed'> & {interview_count:number;claim_count:number};
export type Job = {id:string;status:string;stage:string;attempts:number;last_error:string|null;interview_status:string};

async function request<T>(path:string, options:RequestInit = {}):Promise<T>{
  const headers=new Headers(options.headers);
  if(options.body&&!headers.has('content-type'))headers.set('content-type','application/json');
  const response=await fetch(path,{...options,headers,credentials:'same-origin'});
  if(response.status===204)return undefined as T;
  const result=await response.json().catch(()=>({error:'The server returned an unreadable response.'}));
  if(!response.ok)throw Object.assign(new Error(result.error||`Request failed (${response.status})`),{status:response.status,pending:result.pending});
  return result as T;
}
const post=<T,>(path:string,data?:unknown,headers?:HeadersInit)=>request<T>(path,{method:'POST',headers,body:data===undefined?undefined:JSON.stringify(data)});
export const api={
  session:()=>request<{guest:boolean;email?:string;expires_at?:string}>('/api/session'),
  startSession:()=>post<{guest:boolean;expires_at:string}>('/api/session'),
  magicLink:(email:string)=>post<{sent:boolean;message:string}>('/api/auth/magic-link',{email}),
  endSession:()=>request<void>('/api/session',{method:'DELETE'}),
  projects:()=>request<{projects:ProjectCard[]}>('/api/projects'),
  createProject:(name:string)=>post<{project:Project}>('/api/projects',{name}),
  sample:()=>post<{project:Project}>('/api/projects/sample'),
  project:(id:string)=>request<{project:Project}>(`/api/projects/${id}`),
  addHypotheses:(id:string,hypotheses:{statement:string;prediction:string;confidence:number}[])=>post<{project:Project}>(`/api/projects/${id}/hypotheses`,{hypotheses}),
  seal:(id:string)=>post<{seal:{seq:number;head:string;created_at:string;count:number};project:Project}>(`/api/projects/${id}/seal`),
  preview:(text:string)=>post<{redacted_text:string;redactions:number;turns:Pick<Turn,'idx'|'speaker'|'body'|'is_question'>[];malformed_lines:number;words:number}>('/api/transcripts/preview',{text}),
  addInterview:(id:string,label:string,text:string,key:string)=>post<{interview:Interview;job_id:string}>(`/api/projects/${id}/interviews`,{label,text,consent:true},{'idempotency-key':crypto.randomUUID(),...(key?{'x-groq-api-key':key}:{})}),
  job:(id:string)=>request<Job>(`/api/jobs/${id}`),
  review:(id:string,status:'accepted'|'disputed',reason?:string)=>post<{ok:boolean}>(`/api/claims/${id}/review`,{status,reason}),
  memo:(id:string)=>request<{markdown:string}>(`/api/projects/${id}/memo`),
  saveMind:(id:string,change_mind:string)=>post<{change_mind:string}>(`/api/projects/${id}/mind`,{change_mind}),
  audit:(id:string)=>request<{events:{actor:string;action:string;detail:string;created_at:string}[]}>(`/api/projects/${id}/audit`),
  disclosure:(id:string)=>request<{calls:{provider:string;model:string;tokens_in:number;tokens_out:number;created_at:string}[]}>(`/api/projects/${id}/disclosure`),
  deleteProject:(id:string)=>request<void>(`/api/projects/${id}`,{method:'DELETE'}),
};
