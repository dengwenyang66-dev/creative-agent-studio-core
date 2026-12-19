import {createHash} from 'node:crypto';

// Review access is narrower than production access: a fixed, checked candidate may be
// read for QC without being approved. Neither access grants permission to mutate it.
export const candidateHash = candidate => createHash('sha256').update(JSON.stringify(candidate.content)).digest('hex');
export function approvedReviewInput({store,projectId,refs,node}) {
  const matches=(refs??[]).filter(ref=>{
    if(ref.type!=='DELIVERY')return false;
    const delivery=store.record(projectId,'DELIVERY',ref.id,ref.revisionId);
    return delivery.node===node && delivery.locked===true && delivery.projectId===projectId;
  });
  // A candidate may name the same approved source under multiple purposes
  // (for example, approved_D04 and approved_D04_style). That is one exact
  // input, not an ambiguity. Different IDs or revisions remain a hard stop.
  const unique=[...new Map(matches.map(ref=>[`${ref.id}@${ref.revisionId}`,ref])).values()];
  if(unique.length!==1)throw Object.assign(new Error(`Expected one exact locked ${node} review input`),{code:'REVIEW_UPSTREAM_INPUT_MISSING'});
  const ref=unique[0],delivery=store.record(projectId,'DELIVERY',ref.id,ref.revisionId);
  return {ref,delivery,binding:{id:delivery.id,revisionId:delivery.revisionId,contentHash:candidateHash(delivery)}};
}
export function reviewIncludesApprovedInput(review,binding,key='approvedD08') {
  const actual=review?.reviewInputs?.[key];
  return Boolean(binding && actual && actual.id===binding.id &&
    actual.revisionId===binding.revisionId && actual.contentHash===binding.contentHash);
}
export function assetReviewBinding(asset,state) {
  if(!asset||!state||asset.id!==state.assetId||asset.stateId!==state.id||asset.stateRevisionId!==state.revisionId)return null;
  const recordHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return {id:asset.id,revisionId:asset.revisionId,recordHash:recordHash(asset),stateId:state.id,stateRevisionId:state.revisionId,stateHash:recordHash(state),viewHashes:(asset.views??[]).map(view=>({viewId:view.viewId,viewType:view.viewType,mediaId:view.mediaId,mediaRevisionId:view.mediaRevisionId,sha256:view.sha256})).sort((a,b)=>a.viewId.localeCompare(b.viewId))};
}
export function reviewIncludesApprovedAssets(review,bindings) {
  const actual=review?.reviewInputs?.approvedAssets;
  if(!Array.isArray(bindings)||!Array.isArray(actual)||actual.length!==bindings.length)return false;
  const signature=rows=>JSON.stringify(rows.map(row=>({id:row.id,revisionId:row.revisionId,recordHash:row.recordHash,stateId:row.stateId,stateRevisionId:row.stateRevisionId,stateHash:row.stateHash,viewHashes:row.viewHashes})).sort((a,b)=>a.id.localeCompare(b.id)));
  return signature(actual)===signature(bindings);
}
export function hasBlockingReviewIssue(issues,delivery) {
  return currentReviewIssues(issues).some(issue=>issue.status==='OPEN' && issue.category==='A09_REVIEW_INPUT_INCOMPLETE' &&
    issue.target?.deliveryId===delivery.id && issue.target?.contentHash===candidateHash(delivery));
}
function currentReviewIssues(issues=[]) {
  const latest=new Map();
  for(const [index,issue] of issues.entries()) {
    const previous=latest.get(issue.id),revision=value=>Number(String(value?.revisionId??'r0').replace(/^r/i,''))||0;
    if(!previous||revision(issue)>revision(previous.issue)||revision(issue)===revision(previous.issue)&&index>previous.index)latest.set(issue.id,{issue,index});
  }
  return [...latest.values()].map(row=>row.issue);
}
export function candidateForA09InputAuditRereview(issues,delivery) {
  // Permit a new review of the unchanged candidate after its earlier review was
  // held for incomplete inputs. This projection is transient and never changes
  // the stored candidate or its historical review/decision status.
  return hasBlockingReviewIssue(issues,delivery)&&['AWAITING_HUMAN_APPROVAL','REWORK'].includes(delivery?.status)
    ? {...delivery,status:'QC_REVIEW'}
    : delivery;
}
export function deliveryReviewGateView(issues,delivery) {
  const issue=currentReviewIssues(issues).find(row=>row.status==='OPEN'&&row.category==='A09_REVIEW_INPUT_INCOMPLETE'&&row.target?.deliveryId===delivery?.id&&row.target?.contentHash===candidateHash(delivery));
  if(!issue)return delivery;
  const priorStatus=delivery.qc?.qc03?.status,gateStatus=['PASS','SIMULATED_PASS'].includes(priorStatus)?'BLOCKED':priorStatus;
  return {...delivery,status:delivery.status==='AWAITING_HUMAN_APPROVAL'?'QC_REVIEW':delivery.status,reviewAuditHold:{issueId:issue.id,category:issue.category,reason:'A09审核未收到合同要求的精确上游资料；历史模型结论保留，但不能作为有效放行依据。'},qc:{...delivery.qc,qc03:{...(delivery.qc?.qc03??{}),status:gateStatus,effectiveStatus:'BLOCKED',auditIssueId:issue.id}}};
}
export function checkReviewAccess({projectId,candidate,checks}) {
  if (!candidate || candidate.projectId !== projectId) return 'PROJECT_MISMATCH';
  if (candidate.locked || candidate.status !== 'QC_REVIEW') return 'CANDIDATE_NOT_REVIEWABLE';
  if (checks?.qc01?.status !== 'PASS') return 'QC01_REQUIRED';
  if (checks?.qc02?.status !== 'PASS') return 'QC02_REQUIRED';
  return null;
}
export function reviewIsCurrent(review,candidate) {
  // QC_REVIEW.revisionId versions the review record itself, not the delivery
  // revision it inspected. Bind freshness to the exact project, delivery and
  // immutable content hash so metadata-only approval revisions keep their QC,
  // while any content edit invalidates it.
  return Boolean(review && candidate && review.projectId===candidate.projectId && review.deliveryId===candidate.id && review.contentHash===candidateHash(candidate));
}
export function checkProductionAccess({projectId,candidate,review}) {
  if (!candidate || candidate.projectId!==projectId) return 'PROJECT_MISMATCH';
  if (!reviewIsCurrent(review,candidate) || review.verdict!=='PASS') return 'PROFESSIONAL_QC_REQUIRED';
  if (candidate.simulationOnly || review.simulationOnly) return 'SIMULATION_NOT_PRODUCTION';
  if (!candidate.locked || candidate.humanApproval!=='APPROVE') return 'HUMAN_APPROVAL_REQUIRED';
  return null;
}
