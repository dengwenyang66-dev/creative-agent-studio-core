const supportedTypes=new Set(['object','array','string','integer','number','boolean']);

// This is the conservative strict subset used for `codex exec --output-schema`.
// It is intentionally separate from the full business-delivery JSON Schemas.
export function assertCodexOutputSchema(schema,{path='$'}={}){
  if(!schema||typeof schema!=='object'||Array.isArray(schema))throw Object.assign(new Error(`${path}: schema object required`),{code:'CODEX_SCHEMA_OBJECT_REQUIRED'});
  if(typeof schema.type!=='string'||!supportedTypes.has(schema.type))throw Object.assign(new Error(`${path}: explicit supported type required`),{code:'CODEX_SCHEMA_TYPE_REQUIRED'});
  const allowed=new Set(['type','required','properties','additionalProperties','items','enum','description','title']);
  const unsupported=Object.keys(schema).filter(key=>!allowed.has(key));
  if(unsupported.length)throw Object.assign(new Error(`${path}: unsupported keyword(s): ${unsupported.join(', ')}`),{code:'CODEX_SCHEMA_KEYWORD_UNSUPPORTED',keywords:unsupported});
  if(schema.enum!==undefined){
    if(!Array.isArray(schema.enum)||!schema.enum.length||schema.enum.some(value=>!matchesType(value,schema.type)))throw Object.assign(new Error(`${path}: enum values must match ${schema.type}`),{code:'CODEX_SCHEMA_ENUM_TYPE_MISMATCH'});
  }
  if(schema.type==='object'){
    if(!schema.properties||typeof schema.properties!=='object'||Array.isArray(schema.properties))throw Object.assign(new Error(`${path}: object properties required`),{code:'CODEX_SCHEMA_PROPERTIES_REQUIRED'});
    if(schema.additionalProperties!==false)throw Object.assign(new Error(`${path}: strict objects require additionalProperties:false`),{code:'CODEX_SCHEMA_ADDITIONAL_PROPERTIES_REQUIRED'});
    const keys=Object.keys(schema.properties),required=schema.required;
    if(!Array.isArray(required)||keys.some(key=>!required.includes(key))||required.some(key=>!Object.hasOwn(schema.properties,key)))throw Object.assign(new Error(`${path}: required must list every property and no unknown keys`),{code:'CODEX_SCHEMA_REQUIRED_MISMATCH'});
    for(const [key,child]of Object.entries(schema.properties))assertCodexOutputSchema(child,{path:`${path}.properties.${key}`});
  }else if(schema.type==='array'){
    if(!schema.items)throw Object.assign(new Error(`${path}: array items schema required`),{code:'CODEX_SCHEMA_ITEMS_REQUIRED'});
    assertCodexOutputSchema(schema.items,{path:`${path}.items`});
  }else if(schema.required!==undefined||schema.properties!==undefined||schema.items!==undefined||schema.additionalProperties!==undefined){
    throw Object.assign(new Error(`${path}: object/array keyword conflicts with ${schema.type}`),{code:'CODEX_SCHEMA_KEYWORD_TYPE_MISMATCH'});
  }
  return true;
}

function matchesType(value,type){
  switch(type){
    case'object':return value!==null&&typeof value==='object'&&!Array.isArray(value);
    case'array':return Array.isArray(value);
    case'string':return typeof value==='string';
    case'integer':return Number.isInteger(value);
    case'number':return typeof value==='number'&&Number.isFinite(value);
    case'boolean':return typeof value==='boolean';
    default:return false;
  }
}
