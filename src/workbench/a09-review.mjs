import {randomUUID} from 'node:crypto';
import {candidateHash,reviewIsCurrent} from './review-gates.mjs';

// Called only with a returned, parsed review. It never changes the reviewed candidate.
export function persistA09Review({store,projectId,candidate,review,executionId,origin='REAL_MODEL',owner='A02',contract='D08',reviewInputs=null}) {
  if (!candidate || candidate.projectId!==projectId || store.latestRevision(projectId,'DELIVERY',candidate.id)!==candidate.revisionId) throw Error('REVIEW_TARGET_STALE');
  if (!['PASS','FAIL','BLOCKED'].includes(review?.verdict) || !Array.isArray(review.findings) || typeof review.summary!=='string') throw Error('REVIEW_OUTPUT_INVALID');
  const target={projectId,deliveryId:candidate.id,revisionId:candidate.revisionId,contentHash:candidateHash(candidate)};
  if(!reviewIsCurrent(target,store.record(projectId,'DELIVERY',candidate.id)))throw Error('REVIEW_TARGET_STALE');
  const qc=store.addRecord(projectId,'QC_REVIEW',{id:`qc_${randomUUID().replaceAll('-','').slice(0,12)}`,...target,targetRevisionId:candidate.revisionId,verdict:review.verdict,findings:review.findings,summary:review.summary,executionId,origin,projectMode:store.project(projectId).mode,modelOutputOnly:origin==='REAL_MODEL',reviewInputs},{status:review.verdict});
  let issue=null;
  if(review.verdict!=='PASS')issue=store.addRecord(projectId,'ISSUE',{id:`issue_${randomUUID().replaceAll('-','').slice(0,12)}`,category:'PROFESSIONAL_QC',owner,target,reviewId:qc.id,evidence:review.findings,allowedChanges:'仅经确认的问题字段',preserve:'保留已确认且有原文依据的内容'},{status:'OPEN'});
  const next=store.addRecord(projectId,'DELIVERY',{...candidate,reviewedTarget:target,qcReviewId:qc.id,qcReviewRevisionId:qc.revisionId,qc:{...candidate.qc,qc03:{status:review.verdict,kind:origin,reviewer:'A09',basis:`${contract} contract and original source`,conclusion:review.summary,evidence:review.findings,reviewId:qc.id,reviewedRevisionId:target.revisionId,reviewedContentHash:target.contentHash}},humanApproval:'PENDING'},{status:review.verdict==='PASS'?'AWAITING_HUMAN_APPROVAL':'REWORK'});
  // The new delivery revision records QC without mutating the model candidate or granting approval.
  return {qc,issue,delivery:next,humanApproval:'PENDING',productionRelease:false};
}
