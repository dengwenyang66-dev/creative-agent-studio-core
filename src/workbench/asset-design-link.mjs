import {createHash} from 'node:crypto';

const digest=content=>createHash('sha256').update(JSON.stringify(content)).digest('hex');
const nodeForKind={CHARACTER:'MASTER_CHARACTER',SCENE:'MASTER_SCENE',PROP:'MASTER_PROP'};

// Validate an exact text/style-to-image link before a formal image candidate is stored.
// This does not perform visual QC or approve the asset.
export function validateAssetDesignLink({store,projectId,asset}){
  const link=asset.designLink;
  if(asset.productionStage!=='FORMAL_IMAGE_ASSET'&&!link)return null;
  if(!link?.textDesign?.id||!link.textDesign.revisionId||!link.textDesign.contentHash||!link?.style?.id||!link.style.revisionId||!link.style.contentHash)throw Error('ASSET_DESIGN_LINK_REQUIRED');
  const project=store.project(projectId),simulation=project.mode==='SIMULATION';
  const readExact=(ref,node)=>{
    const d=store.record(projectId,'DELIVERY',ref.id,ref.revisionId);
    if(d.node!==node||!store.isLatestRevision(projectId,'DELIVERY',ref.id,ref.revisionId))throw Error('ASSET_DESIGN_LINK_NOT_CURRENT');
    if(digest(d.content)!==ref.contentHash)throw Error('ASSET_DESIGN_LINK_HASH_MISMATCH');
    return d;
  };
  const text=readExact(link.textDesign,nodeForKind[asset.kind]);
  const style=readExact(link.style,'VISUAL_BIBLE');
  const textApproved=text.status==='TEXT_DESIGN_APPROVED'&&text.designDecision==='APPROVE'&&text.qc?.qc03?.status==='PASS'&&text.qc?.qc03?.kind==='REAL_MODEL'&&text.qcReviewId;
  if(!textApproved)throw Error('ASSET_DESIGN_LINK_TEXT_NOT_APPROVED');
  if(!style.locked||!(style.status==='APPROVED'||simulation&&style.status==='SIMULATED_APPROVED'))throw Error('ASSET_DESIGN_LINK_STYLE_NOT_APPROVED');
  if(text.candidateStage!=='TEXT_DESIGN_ONLY'||text.scope?.assetTarget?.assetId!==asset.id)throw Error('ASSET_DESIGN_LINK_TARGET_MISMATCH');
  if(!text.inputRefs?.some(x=>x.type==='DELIVERY'&&x.id===style.id&&x.revisionId===style.revisionId))throw Error('ASSET_DESIGN_LINK_STYLE_MISMATCH');
  if(asset.productionStage==='FORMAL_IMAGE_ASSET'&&!asset.views?.length)throw Error('FORMAL_IMAGE_FILE_REQUIRED');
  return{projectId,assetId:asset.id,textDesign:{id:text.id,revisionId:text.revisionId,contentHash:link.textDesign.contentHash},style:{id:style.id,revisionId:style.revisionId,contentHash:link.style.contentHash},qcStatus:asset.qc??null,humanApproval:asset.humanApproval??'PENDING',downstreamAllowed:Boolean(asset.locked&&asset.status==='APPROVED'&&!simulation)};
}
