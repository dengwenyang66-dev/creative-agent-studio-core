import Ajv2020 from 'ajv/dist/2020.js';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const schema=JSON.parse(await readFile(path.join(root,'schemas/wp01-delivery-content.schema.json'),'utf8'));
const validate=new Ajv2020({strict:false,allErrors:true}).compile({...schema,oneOf:undefined,$ref:'#/$defs/D08'});

// Source quotations and project-assigned location IDs are evidence, never inferred from names.
export function validateD08(content,{sourceText,locationIds=[]}={}){
  const schemaValid=!!validate(content),errors=schemaValid?[]:(validate.errors??[]).map(x=>({code:'SCHEMA_INVALID',path:x.instancePath,rule:x.keyword,details:x.params}));
  const unresolved=[];
  if(typeof sourceText!=='string'||!sourceText.trim())errors.push({code:'SOURCE_REQUIRED'});
  const seenScenes=new Set(),seenEvents=new Set(),assets=new Set((content?.asset_requirements??[]).map(x=>x.name));let lastOffset=-1;
  const checkSpans=(spans,path)=>{for(const s of spans??[])if(typeof s!=='string'||!s.trim()||!sourceText?.includes(s))errors.push({code:'SOURCE_SPAN_NOT_FOUND',path})};
  for(const [i,asset] of (content?.asset_requirements??[]).entries())checkSpans(asset.source_span_refs,`/asset_requirements/${i}`);
  for(const scene of content?.scene_occurrences??[]){
    if(seenScenes.has(scene.scene_occurrence_id))errors.push({code:'DUPLICATE_SCENE_ID',scene:scene.scene_occurrence_id});seenScenes.add(scene.scene_occurrence_id);
    const offset=sourceText?.indexOf(scene.source_span_refs?.[0]??'')??-1;if(offset>=0&&offset<lastOffset)errors.push({code:'SCENE_SOURCE_ORDER',scene:scene.scene_occurrence_id});if(offset>=0)lastOffset=offset;
    if(scene.location_asset_id==='UNRESOLVED')unresolved.push({scene:scene.scene_occurrence_id,requirement:'REGISTER_STORY_SPACE_AND_ASSET'});
    else if(!locationIds.includes(scene.location_asset_id))errors.push({code:'LOCATION_ID_UNRESOLVED',scene:scene.scene_occurrence_id});
    for(const quote of scene.source_span_refs??[])if(typeof quote!=='string'||!quote.trim()||!sourceText?.includes(quote))errors.push({code:'SOURCE_SPAN_NOT_FOUND',scene:scene.scene_occurrence_id});
    const characterIds=new Set();for(const c of scene.characters??[]){if(!c||typeof c!=='object'||!c.character_id)continue;if(characterIds.has(c.character_id))errors.push({code:'DUPLICATE_CHARACTER_ID',scene:scene.scene_occurrence_id});characterIds.add(c.character_id);checkSpans(c.source_span_refs,`character:${c.character_id}`)}
    const eventIds=new Set();for(const e of scene.events??[]){if(!e||typeof e!=='object'||!e.event_id)continue;if(seenEvents.has(e.event_id))errors.push({code:'DUPLICATE_EVENT_ID',event:e.event_id});seenEvents.add(e.event_id);eventIds.add(e.event_id);checkSpans(e.source_span_refs,`event:${e.event_id}`)}
    for(const trigger of scene.state_triggers??[]){if(!eventIds.has(trigger.event_id))errors.push({code:'STATE_TRIGGER_EVENT_MISSING',event:trigger.event_id});checkSpans(trigger.source_span_refs,`state:${trigger.event_id}`)}
    for(const name of scene.asset_requirement_names??[])if(!assets.has(name))errors.push({code:'ASSET_REQUIREMENT_MISSING',name});
    const dialogue=scene.dialogue;if(dialogue){if((dialogue.status==='PRESENT')!==Boolean(dialogue.lines?.length))errors.push({code:'DIALOGUE_STATUS_MISMATCH',scene:scene.scene_occurrence_id});for(const line of dialogue.lines??[]){if(!characterIds.has(line.speaker_id))errors.push({code:'DIALOGUE_SPEAKER_MISSING',speaker:line.speaker_id});if(!sourceText?.includes(line.verbatim))errors.push({code:'DIALOGUE_NOT_VERBATIM',speaker:line.speaker_id})}}
  }
  return {schemaValid,errors,unresolved,deterministicPass:errors.length===0,professionalQc:'NOT_EXECUTED',coverage:'REQUIRES_INDEPENDENT_REVIEW'};
}
