'use strict';
// Ownership is not first contact or permission to contact. Public intake may
// point to an active referral, but never create its own claim state.
function routeNewWebsiteLead(lead, agents) {
  const next={...lead};
  for (const field of ['autoAssignedTo','claimedBy','claimedByName','claimedAt','claimDue','contactDue']) delete next[field];
  const eligible=(agents||[]).filter(a=>a?.id&&a.active!==false&&['agent','broker'].includes(a.role));
  const referral=eligible.find(a=>String(a.id)===String(next.referredById||''));
  const supplied=eligible.find(a=>String(a.id)===String(next.assignedAgentId||''));
  const owner=referral||supplied||(eligible.length===1?eligible[0]:null);
  next.assignedAgentId=owner?.id||'';
  next.assignedAgentName=owner?.name||'';
  if(owner&&eligible.length===1)next.autoAssignedTo=owner.id;
  return next;
}
function claimRequired(lead){
  return !!(lead?.id&&!lead.claimedBy&&(!lead.assignedAgentId||String(lead.autoAssignedTo||'')!==String(lead.assignedAgentId)));
}
module.exports={routeNewWebsiteLead,claimRequired};
