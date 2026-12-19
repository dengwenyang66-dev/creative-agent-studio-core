import { createHash } from 'node:crypto';

export const approvalContentHash = record => createHash('sha256').update(JSON.stringify(record?.content)).digest('hex');

/** Resolve one immutable approval revision inside its project/environment scope. */
export function resolveApprovalStatus({ record, projectId, projectMode, expectedRevisionId, expectedContentHash, latestRevisionId, requireDecisionEvidence = false } = {}) {
  const reasons = [];
  const contentHash = approvalContentHash(record);
  if (!record) reasons.push('RECORD_MISSING');
  if (record?.projectId !== projectId) reasons.push('PROJECT_MISMATCH');
  if (expectedRevisionId && record?.revisionId !== expectedRevisionId) reasons.push('REVISION_MISMATCH');
  if (expectedContentHash && contentHash !== expectedContentHash) reasons.push('CONTENT_HASH_MISMATCH');
  if (latestRevisionId && record?.revisionId !== latestRevisionId) reasons.push('STALE_REVISION');
  if (record?.locked !== true) reasons.push('NOT_LOCKED');

  const status = record?.status ?? 'MISSING';
  if (status === 'SIMULATED_APPROVED') {
    if (projectMode !== 'SIMULATION') reasons.push('SIMULATED_APPROVAL_OUT_OF_SCOPE');
    if (record?.simulationOnly !== true) reasons.push('SIMULATION_SCOPE_MARKER_MISSING');
    if (record?.humanApproval !== 'SIMULATED_APPROVE') reasons.push('SIMULATED_DECISION_MISSING');
  } else if (status === 'APPROVED') {
    if (record?.humanApproval !== 'APPROVE') reasons.push('FORMAL_DECISION_MISSING');
  } else {
    reasons.push(`STATUS_NOT_APPROVED:${status}`);
  }

  if (requireDecisionEvidence && ['APPROVED', 'SIMULATED_APPROVED'].includes(status)) {
    if (record?.decisionBy !== 'LOCAL_USER' || !Number.isFinite(Date.parse(record?.decisionAt ?? ''))) reasons.push('DECISION_EVIDENCE_MISSING');
    const reviewedHash = record?.qc?.qc03?.reviewedContentHash;
    if (!/^[a-f0-9]{64}$/.test(contentHash) || reviewedHash !== contentHash) reasons.push('DECISION_CONTENT_NOT_BOUND_TO_QC_HASH');
  }

  return {
    approved: reasons.length === 0,
    status,
    effectiveStatus: reasons.length === 0 ? status : 'BLOCKED',
    scope: status === 'SIMULATED_APPROVED' ? 'SIMULATION_PROJECT_ONLY' : status === 'APPROVED' ? 'PRODUCTION' : 'NONE',
    projectId: record?.projectId ?? null,
    revisionId: record?.revisionId ?? null,
    contentHash,
    decisionBy: record?.decisionBy ?? null,
    decisionAt: record?.decisionAt ?? null,
    reasons,
  };
}

/** D13 uses the same immutable approval decision in the UI, static preflight and execution gate. */
export function resolveD13SceneStateApproval(options = {}) {
  const { record } = options;
  const base = resolveApprovalStatus({ ...options, requireDecisionEvidence: true });
  const reasons = [...base.reasons];
  if (record?.node !== 'EPISODE_LOCATIONS') reasons.push('WRONG_DELIVERY_NODE');
  for (const key of ['qc01', 'qc02', 'qc03']) {
    if (!['PASS', 'SIMULATED_PASS'].includes(record?.qc?.[key]?.status)) reasons.push(`QC_NOT_PASSED:${key}`);
  }
  const imageSha = record?.content?.image?.sha256;
  const imageFile = (record?.files ?? []).find(file => file.role === 'EPISODE_SCENE_STATE_IMAGE');
  if (!imageFile || imageFile.sha256 !== imageSha || record?.qc?.qc03?.imageSha256 !== imageSha) reasons.push('NIGHT_IMAGE_HASH_NOT_BOUND');
  return { ...base, approved: reasons.length === 0, effectiveStatus: reasons.length === 0 ? base.status : 'BLOCKED', reasons };
}

/** Match a task's exact scene-asset revision to D13's spatial-inheritance record, independent of alias purpose. */
export function findD13SpatialAssetRef(d13, refs = []) {
  const expected = d13?.content?.spatialInheritance?.standardSceneRef;
  if (!expected?.id || !expected?.revisionId) return null;
  return refs.find(ref => ref.type === 'ASSET' && ref.id === expected.id && ref.revisionId === expected.revisionId) ?? null;
}

export function findD13D10Ref(d13, refs = []) {
  const expected = d13?.content?.d10;
  if (!expected?.id || !expected?.revisionId) return null;
  return refs.find(ref => ref.type === 'DELIVERY' && ref.id === expected.id && ref.revisionId === expected.revisionId) ?? null;
}
