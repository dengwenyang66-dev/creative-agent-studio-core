import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {assertCodexOutputSchema} from './codex-output-schema.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const fail=(code,message)=>Object.assign(new Error(message),{code});
const safeId=value=>{if(typeof value!=='string'||! /^[A-Za-z0-9_-]{1,96}$/.test(value))throw fail('CODEX_SCOPE_INVALID','Project, task and request identifiers must be safe local IDs');return value};
const imageExt=mime=>({'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp'})[mime]??null;
const sniffMime=b=>b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':b[0]===255&&b[1]===216?'image/jpeg':b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'?'image/webp':null;
const childEnvironmentKeys=['PATH','PATHEXT','SYSTEMROOT','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP','CODEX_HOME','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','http_proxy','https_proxy','all_proxy','no_proxy','SSL_CERT_FILE','SSL_CERT_DIR'];
export function codexChildEnvironment(source=process.env){return Object.fromEntries(childEnvironmentKeys.filter(key=>source[key]!==undefined).map(key=>[key,source[key]]))}

export const codexCliCapabilities=Object.freeze({
  version:'0.172.0',
  nonInteractive:true,
  directImageAttachments:true,
  multiImageAttachments:true,
  jsonlEvents:true,
  outputSchema:true,
  chatgptProviderInternalRetryControl:'UNCONTROLLED_BY_SUPPORTED_USER_CONFIG',
  chatgptProviderTransportFallback:'WEBSOCKET_TO_HTTPS_POSSIBLE',
  ephemeralSessions:true,
  imageUnderstanding:'ATTACHMENT_PATH_SUPPORTED_TOOL_USE_UNVERIFIED',
  imageGeneration:'UNVERIFIED',
  imageEditing:'UNVERIFIED',
  returnedModelIdentity:'UNKNOWN_UNTIL_RUNTIME_EVENT',
  usageAndAccountQuota:'UNKNOWN'
});

// Stages only exact verified input images and prepares a hermetic, read-only CLI invocation.
// This function never launches Codex or contacts a provider.
export async function prepareCodexVisionInvocation({runtimeRoot,projectId,taskId,requestId=randomUUID(),projectRoot,prompt,references,modelId='gpt-6-luna',nodeExecutable,codexEntry,outputSchema,timeoutMs=420000}){
  safeId(projectId);safeId(taskId);safeId(requestId);
  if(!runtimeRoot||!projectRoot||!prompt?.trim()||!Array.isArray(references)||references.length<1||references.length>12||!nodeExecutable||!codexEntry||!outputSchema||typeof modelId!=='string'||! /^[A-Za-z0-9_.-]{1,100}$/.test(modelId)||!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>420000)throw fail('CODEX_REQUEST_INVALID','A bounded task, exact image refs, pinned CLI, schema and isolated paths are required');
  try{assertCodexOutputSchema(outputSchema)}catch(error){throw fail(error.code??'CODEX_SCHEMA_INVALID',error.message)}
  const project=await realpath(projectRoot),runRoot=path.resolve(runtimeRoot,'codex-cli','vision',projectId,`${taskId}-${requestId}`);
  const base=path.resolve(runtimeRoot,'codex-cli','vision',projectId);
  if(!runRoot.startsWith(base+path.sep))throw fail('CODEX_SCOPE_INVALID','Run directory escaped the project-specific CLI area');
  await mkdir(runRoot,{recursive:true});
  const inputRoot=path.join(runRoot,'inputs');await mkdir(inputRoot,{recursive:true});
  const manifest=[];
  for(const [index,ref] of references.entries()){
    if(!ref.mediaId||!ref.revisionId||!ref.relativePath||!ref.purpose||! /^[a-f0-9]{64}$/.test(ref.sha256??''))throw fail('CODEX_REFERENCE_INVALID','Each attached image needs an exact identity, purpose and SHA-256');
    const candidate=path.resolve(project,ref.relativePath);if(!candidate.startsWith(project+path.sep))throw fail('CODEX_REFERENCE_SCOPE','Image reference escaped its project');
    const actualPath=await realpath(candidate);if(!actualPath.startsWith(project+path.sep))throw fail('CODEX_REFERENCE_SCOPE','Image symlink escaped its project');
    const bytes=await readFile(actualPath),mime=sniffMime(bytes);if(bytes.length>32*1024*1024||!mime||sha(bytes)!==ref.sha256)throw fail('CODEX_REFERENCE_INVALID','Image signature, size or content hash failed verification');
    const staged=path.join(inputRoot,`image-${String(index+1).padStart(2,'0')}${imageExt(mime)}`);await writeFile(staged,bytes,{flag:'wx'});
    manifest.push({order:index+1,mediaId:ref.mediaId,revisionId:ref.revisionId,purpose:ref.purpose,relativePath:path.relative(runRoot,staged).replaceAll('\\','/'),sha256:sha(bytes),byteLength:bytes.length,mime,source:'EXACT_LOCAL_FILE_BYTES'});
  }
  const schemaPath=path.join(runRoot,'output.schema.json'),promptPath=path.join(runRoot,'prompt.txt'),lastMessagePath=path.join(runRoot,'final-message.json');
  await writeFile(schemaPath,JSON.stringify(outputSchema,null,2),{flag:'wx'});await writeFile(promptPath,prompt,{flag:'wx'});
  const args=[codexEntry,'exec','--json','--ephemeral','--ignore-user-config','--config','features.unbounded_connection_retries=false','--skip-git-repo-check','--sandbox','read-only','--cd',runRoot,'--model',modelId,'--output-schema',schemaPath,'--output-last-message',lastMessagePath,'--color','never',...manifest.flatMap(x=>['--image',path.join(runRoot,...x.relativePath.split('/'))]),'-'];
  const retryPolicy={launcherRetries:0,chatgptProviderInternalRetries:'NOT_RELIABLY_CONFIGURABLE',httpRequestRetriesDefault:4,streamRetriesDefault:5,websocketToHttpsFallback:'POSSIBLE',unboundedConnectionRetryFeature:'DISABLED_PER_INVOCATION'};
  await writeFile(path.join(runRoot,'input-manifest.json'),JSON.stringify({projectId,taskId,requestId,modelId,cliVersion:codexCliCapabilities.version,timeoutMs,retryPolicy,workingDirectory:runRoot,sandbox:'read-only',ephemeral:true,images:manifest},null,2),{flag:'wx'});
  return {requestId,projectId,taskId,modelId,cliVersion:codexCliCapabilities.version,runRoot,promptPath,schemaPath,lastMessagePath,manifest,args,executable:nodeExecutable,timeoutMs,retryPolicy,launcherRetries:0,authorized:false,providerCall:false};
}

function killTree(pid){return new Promise(resolve=>{const p=spawn('taskkill.exe',['/F','/T','/PID',String(pid)],{windowsHide:true,stdio:'ignore'});p.on('close',()=>resolve());p.on('error',()=>resolve())})}
// Execution is intentionally a separate, explicit capability. Callers must provide a per-run
// signed/recorded authorization and transactional reserve function; there is no retry path.
export async function executeCodexVisionInvocation(prepared,{authorization,reserveCall,signal}={}){
  if(!authorization||authorization.requestId!==prepared.requestId||authorization.maxCalls!==1||authorization.approved!==true)throw fail('CODEX_CALL_NOT_AUTHORIZED','A one-call user-approved Codex visual test grant is required');
  if(typeof reserveCall!=='function')throw fail('CODEX_BUDGET_REQUIRED','Persisted CLI budget reservation is required');
  if(prepared.launcherRetries!==0||prepared.authorized!==false)throw fail('CODEX_REQUEST_INVALID','Unexpected launcher retry or prepared state');
  await reserveCall({requestId:prepared.requestId,projectId:prepared.projectId,taskId:prepared.taskId,modelId:prepared.modelId,maxCalls:1});
  const startedAt=new Date().toISOString(),start=Date.now(),stdout=[],stderr=[],prompt=await readFile(prepared.promptPath,'utf8');let byteCount=0,child;
  const result=new Promise((resolve,reject)=>{
    child=spawn(prepared.executable,prepared.args,{cwd:prepared.runRoot,windowsHide:true,shell:false,env:codexChildEnvironment(),stdio:['pipe','pipe','pipe']});
    const capture=(target,chunk)=>{byteCount+=chunk.length;if(byteCount>8*1024*1024){child.kill();reject(fail('CODEX_OUTPUT_LIMIT','Codex JSONL output exceeded the local 8 MiB limit'));return}target.push(chunk.toString('utf8'))};
    child.stdout.on('data',c=>capture(stdout,c));child.stderr.on('data',c=>capture(stderr,c));child.on('error',reject);child.on('close',(code,signalName)=>resolve({code,signalName}));
    child.stdin.end(prompt);
  });
  const signals=[AbortSignal.timeout(prepared.timeoutMs)];if(signal)signals.push(signal);let reason='EXITED';
  try{const exit=await Promise.race([result,Promise.race(signals.map(s=>new Promise((_,reject)=>s.addEventListener('abort',()=>reject(s.reason),{once:true}))))]);reason=exit.code===0?'COMPLETED':'FAILED'}
  catch{reason='OUTCOME_UNKNOWN';if(process.platform==='win32'&&child?.pid)await killTree(child.pid);else child?.kill('SIGTERM');await Promise.race([result,new Promise(r=>setTimeout(r,2000))])}
  const events=stdout.join('').split(/\r?\n/).filter(Boolean);let actualModel=null,usage=null,finalEvent=null;
  for(const line of events){try{const e=JSON.parse(line);if(e.model||e.model_id)actualModel=e.model??e.model_id;if(e.usage)usage=e.usage;if(['turn.completed','turn.failed','error'].includes(e.type))finalEvent=e}catch{}}
  const lastMessage=await readFile(prepared.lastMessagePath,'utf8').catch(()=>null);
  const output={requestId:prepared.requestId,projectId:prepared.projectId,taskId:prepared.taskId,status:reason,exitCode:reason==='COMPLETED'?0:null,actualModel,usage,elapsedMs:Date.now()-start,startedAt,finishedAt:new Date().toISOString(),finishEvent:finalEvent,orderedImageRefs:prepared.manifest,stdout:stdout.join(''),stderr:stderr.join('').replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]'),lastMessage,providerCall:true,launcherRetries:0,internalRetryCount:'UNKNOWN_FROM_CLI_PROCESS_RESULT',internalRetryPolicy:prepared.retryPolicy,limitations:actualModel?'':'CLI event stream did not expose a server-confirmed model identity'};
  return output;
}
