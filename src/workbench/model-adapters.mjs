import { readDeepseekCredential } from './deepseek-credential.mjs';
import { createHash } from 'node:crypto';
const requireDigest=bytes=>createHash('sha256').update(bytes).digest('hex');

const definitions=[
  {id:'deepseek-text',modality:'TEXT',provider:'DeepSeek',modelId:'deepseek-flash',capabilities:['TEXT_ANALYSIS','TEXT_GENERATION','TEXT_QC','json_output'],imageInput:false,multiImageInput:false,status:'REAL_TEXT_CALLS_REPORTED',authStorage:'DPAPI_CURRENT_USER'},
  {id:'vision',modality:'VISION',provider:'DeepSeek',capabilities:[],imageInput:true,multiImageInput:true,status:'PAUSED_BY_CAS_R1_0010_DECISION',authStorage:'DPAPI_CURRENT_USER'},
  {id:'codex-cli-vision',modality:'VISION',provider:'Codex CLI',version:'0.172.0',configuredModelId:'gpt-6-luna',capabilities:['VISION_ANALYSIS','VISION_COMPARISON','VISION_QC'],imageInput:true,multiImageInput:true,status:'ATTACHMENT_SUPPORTED_UNVERIFIED',authStorage:'CHATGPT_LOGIN_STATUS_CONFIRMED_QUOTA_UNKNOWN'},
  {id:'codex-image',modality:'IMAGE_GENERATION',provider:'Codex CLI',version:'0.172.0',capabilities:['IMAGE_GENERATION','IMAGE_EDITING','reference_images','file_output'],imageInput:true,multiImageInput:true,status:'UNVERIFIED',authStorage:'CHATGPT_LOGIN_STATUS_CONFIRMED_QUOTA_UNKNOWN'},
  {id:'manual-import',modality:'IMAGE_GENERATION',provider:'Local file import',capabilities:['local_file_import'],imageInput:true,multiImageInput:true,status:'AVAILABLE_AS_AUXILIARY',authStorage:'NONE'}
];
export const modelAdapterDefinitions=Object.freeze(definitions.map(x=>Object.freeze({...x,callsEnabled:false,requestTimeoutMs:420000,maxRetries:0,usageStatus:'UNKNOWN'})));
export function getAdapter(id){return modelAdapterDefinitions.find(x=>x.id===id)??null}
export function createModelRequest({adapterId,projectId,taskId,requestId,inputs=[],parameters={},timeoutMs=60000}){
  const adapter=getAdapter(adapterId);if(!adapter)throw Object.assign(new Error('Unknown model adapter'),{code:'ADAPTER_NOT_REGISTERED'});
  if(['deepseek-text','vision'].includes(adapterId) && parameters.model && parameters.model!=='deepseek-flash')throw Object.assign(new Error('Only deepseek-flash is allowed'),{code:'MODEL_NOT_ALLOWED'});
  if(!projectId||!taskId||!requestId)throw Object.assign(new Error('Model request needs project, task and stable request ID'),{code:'MODEL_REQUEST_FIELDS_REQUIRED'});
  if(!Array.isArray(inputs))throw Object.assign(new Error('Model request inputs must be an explicit array'),{code:'MODEL_INPUTS_INVALID'});
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>420000)throw Object.assign(new Error('Timeout is outside the approved local adapter range'),{code:'MODEL_TIMEOUT_INVALID'});
  return Object.freeze({requestId,adapterId,modality:adapter.modality,projectId,taskId,inputs:inputs.map(x=>({...x})),parameters:{...parameters},timeoutMs,maxRetries:0,createdAt:new Date().toISOString()});
}
export async function invokeModelRequest(request,{authorized=false,simulation=false,runtimeRoot,signal,reserveCall,transport=fetch}={}){
  if(simulation)return{requestId:request.requestId,status:'SIMULATION_ONLY',providerCall:false,outputs:[],usage:'NOT_APPLICABLE'};
  if(request.adapterId==='vision')throw Object.assign(new Error('DeepSeek vision execution is paused by CAS-R1-0010; route visual work to the Codex CLI adapter'),{code:'VISION_ADAPTER_PAUSED'});
  if(!authorized)throw Object.assign(new Error('Model calls remain disabled until separately authorized'),{code:'MODEL_CALL_NOT_AUTHORIZED'});
  if(!['deepseek-text','vision'].includes(request.adapterId)||(request.parameters.model??'deepseek-flash')!=='deepseek-flash')throw Object.assign(new Error('Only deepseek-flash calls are allowed'),{code:'MODEL_NOT_ALLOWED'});
  const vision=request.adapterId==='vision',maxTokens=request.parameters.maxTokens??512;
  const validVisionContent=content=>Array.isArray(content)&&content.some(x=>x.type==='image_url')&&content.every(x=>x.type==='text'&&typeof x.text==='string'||x.type==='image_url'&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(x.image_url?.url??''));
  if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>16384||!Array.isArray(request.inputs)||request.inputs.length===0||request.inputs.some(x=>!['system','user'].includes(x.role)||!(vision?validVisionContent(x.content):typeof x.content==='string')))throw Object.assign(new Error('Invalid model request'),{code:'MODEL_INPUT_INVALID'});
  if(vision){const evidence=request.parameters.referenceEvidence??[],images=request.inputs.flatMap(x=>x.content).filter(x=>x.type==='image_url');if(evidence.length!==images.length||images.some((x,i)=>{const bytes=Buffer.from(x.image_url.url.split(',')[1],'base64');return evidence[i]?.sha256!==requireDigest(bytes)}))throw Object.assign(new Error('Vision images and actual-file evidence differ'),{code:'VISION_EVIDENCE_MISMATCH'});}
  if(typeof reserveCall!=='function')throw Object.assign(new Error('Persisted request budget required'),{code:'MODEL_BUDGET_REQUIRED'});
  const key=await readDeepseekCredential(runtimeRoot);await reserveCall(request);const start=Date.now();
  const signals=[AbortSignal.timeout(request.timeoutMs)];if(signal)signals.push(signal);
  let response;try{response=await transport('https://api.deepseek.com/chat/completions',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${key}`},body:JSON.stringify({model:'deepseek-flash',messages:request.inputs,max_tokens:maxTokens,thinking:{type:'disabled'},response_format:{type:'json_object'},stream:false}),signal:AbortSignal.any(signals)})}catch(e){throw Object.assign(new Error('Model request failed or timed out'),{code:'MODEL_REQUEST_FAILED',elapsedMs:Date.now()-start})}
  const payload=await response.json().catch(()=>({}));const finishReason=payload.choices?.[0]?.finish_reason??null;return {requestId:request.requestId,status:response.ok?'RECEIVED':'FAILED',providerCall:true,httpStatus:response.status,model:payload.model??null,finishReason,outputTruncated:finishReason==='length',elapsedMs:Date.now()-start,usage:payload.usage??null,content:payload.choices?.[0]?.message?.content??null,errorCode:payload.error?.code??null};
}
