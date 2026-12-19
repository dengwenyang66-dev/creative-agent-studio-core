import {createHash} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {createModelRequest} from './model-adapters.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const error=(code,message)=>Object.assign(new Error(message),{code});
const mime=bytes=>bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216?'image/jpeg':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;

// Local-only preparation. The returned request contains image bytes and must
// never be persisted or logged; persist evidence without the data URLs instead.
export async function prepareVisionRequest({projectRoot,projectId,taskId,requestId,prompt,references,maxTokens=2048,timeoutMs=60000}){
  if(!projectRoot||!projectId||!taskId||!requestId||typeof prompt!=='string'||!prompt.trim()||!Array.isArray(references)||references.length<1||references.length>12)throw error('VISION_INPUT_INVALID','Vision request needs a project, prompt and 1-12 explicit local images');
  const root=await realpath(projectRoot),parts=[{type:'text',text:prompt}],evidence=[];
  for(const [order,ref] of references.entries()){
    if(!ref.mediaId||!ref.revisionId||!ref.relativePath||!ref.sha256||!ref.purpose)throw error('VISION_REF_INCOMPLETE','Every image needs exact media identity, revision, path, hash and purpose');
    const absolute=path.resolve(root,ref.relativePath);
    if(!absolute.startsWith(root+path.sep))throw error('VISION_PATH_ESCAPE','Image path escaped the project');
    const actualPath=await realpath(absolute);
    if(!actualPath.startsWith(root+path.sep))throw error('VISION_PATH_ESCAPE','Image symlink escaped the project');
    const bytes=await readFile(actualPath),actual=digest(bytes),type=mime(bytes);
    if(actual!==ref.sha256)throw error('VISION_HASH_MISMATCH','Image bytes differ from the approved media hash');
    if(!type||bytes.length>32*1024*1024)throw error('VISION_FILE_INVALID','Only local PNG, JPEG or WebP up to 32 MiB is supported by this adapter');
    parts.push({type:'text',text:`Reference ${order+1}: ${ref.mediaId}@${ref.revisionId}; purpose: ${ref.purpose}`});
    parts.push({type:'image_url',image_url:{url:`data:${type};base64,${bytes.toString('base64')}`,detail:'original'}});
    evidence.push({order,mediaId:ref.mediaId,revisionId:ref.revisionId,sha256:actual,bytes:bytes.length,mime:type,purpose:ref.purpose,readStatus:'LOCAL_BYTES_VERIFIED_AND_EMBEDDED'});
  }
  const inputs=[{role:'user',content:parts}];
  if(Buffer.byteLength(JSON.stringify({model:'deepseek-flash',messages:inputs,max_tokens:maxTokens}))>48*1024*1024)throw error('VISION_BODY_TOO_LARGE','Inline image request exceeds DeepSeek 48 MiB body limit');
  const request=createModelRequest({adapterId:'vision',projectId,taskId,requestId,inputs,parameters:{model:'deepseek-flash',maxTokens,thinking:'disabled',referenceEvidence:evidence},timeoutMs});
  return {request,evidence};
}
