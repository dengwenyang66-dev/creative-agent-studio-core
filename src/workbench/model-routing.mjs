export const MODEL_CAPABILITIES=Object.freeze([
  'TEXT_ANALYSIS','TEXT_GENERATION','TEXT_QC','VISION_ANALYSIS','VISION_COMPARISON','VISION_QC','IMAGE_GENERATION','IMAGE_EDITING'
]);

const routes=Object.freeze({
  TEXT_ANALYSIS:{adapterId:'deepseek-text',modality:'TEXT',modelId:'deepseek-flash'},
  TEXT_GENERATION:{adapterId:'deepseek-text',modality:'TEXT',modelId:'deepseek-flash'},
  TEXT_QC:{adapterId:'deepseek-text',modality:'TEXT',modelId:'deepseek-flash'},
  VISION_ANALYSIS:{adapterId:'codex-cli-vision',modality:'VISION',modelId:'gpt-6-luna'},
  VISION_COMPARISON:{adapterId:'codex-cli-vision',modality:'VISION',modelId:'gpt-6-luna'},
  VISION_QC:{adapterId:'codex-cli-vision',modality:'VISION',modelId:'gpt-6-luna'},
  IMAGE_GENERATION:{adapterId:'codex-image',modality:'IMAGE_GENERATION',modelId:'Codex image tool (runtime identity unverified)'},
  IMAGE_EDITING:{adapterId:'codex-image',modality:'IMAGE_EDITING',modelId:'Codex image tool (runtime identity unverified)'}
});

export function modelRouteMatrix(adapterStatus={}){
  return MODEL_CAPABILITIES.map(capability=>{
    const route=routes[capability],adapter=adapterStatus[route.adapterId]??{};
    const available=adapter.capabilityVerified===true&&adapter.available===true;
    return {capability,...route,status:available?'READY':'BLOCKED',callStatus:available&&adapter.callsEnabled===true?'ENABLED':'DISABLED',reason:available?null:'CAPABILITY_NOT_VERIFIED',silentFallback:false};
  });
}

export function resolveModelRoute(capability,adapterStatus={}){
  const route=routes[capability];
  if(!route)throw Object.assign(new Error('Unknown task-level model capability'),{code:'MODEL_CAPABILITY_UNKNOWN'});
  const adapter=adapterStatus[route.adapterId]??{};
  if(adapter.capabilityVerified!==true||adapter.available!==true)throw Object.assign(new Error(`Required ${capability} executor is not validated; text fallback is forbidden`),{code:'MODEL_CAPABILITY_UNAVAILABLE',capability,adapterId:route.adapterId,silentFallback:false});
  return {...route,capability,callStatus:adapter.callsEnabled===true?'ENABLED':'DISABLED'};
}
