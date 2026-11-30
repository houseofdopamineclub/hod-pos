"use strict";
const C = require("./core");
function failureExplanation(code) {
  return ({
    "131049": "Meta restricted marketing delivery to this recipient. Do not repeatedly resend.",
    "130472": "Meta's marketing-message experiment prevented delivery to this recipient.",
    "131026": "WhatsApp could not deliver to this number. Availability and recipient settings may be involved.",
    "130429": "Meta's messaging rate limit was reached.",
    "131048": "Meta restricted sending because of spam or quality controls.",
    "131047": "The allowed messaging window was closed.",
    "132001": "The message template was unavailable for this language.",
    "132015": "Meta paused the template.",
    "132016": "Meta disabled the template.",
    "190": "WhatsApp access credentials need attention.",
    "meta_outcome_unknown": "WhatsApp did not confirm whether this send was accepted. Do not resend automatically.",
  })[String(code)] || (code ? `Meta reported error ${String(code).slice(0,40)}. Review before attempting any retry.` : "No failure reason was returned in the saved receipt.");
}
function displayState(lead, campaign, now) {
  if (lead.state !== "dispatching") return lead.state;
  const age = now - Number(lead.dispatchAtMs || 0);
  return age >= 0 && age < 240000 && Number(campaign.leaseUntilMs || 0) > now ? "sending" : "unknown";
}
function projectLeads(docs, campaign, suppressed, now) {
  return docs.map(d => {
    const l = d.data(), state = displayState(l,campaign,now);
    const failed = l.state === "failed" || l.deliveryStatus === "failed";
    return { id:d.id,name:l.name,email:l.email,phone:l.phone,state,
      optedOut:suppressed.has(d.id) || l.state === "opted_out",
      deliveryStatus:l.deliveryStatus || "",joining:l.joining || "",advance:l.advance || "",
      category:l.category || "",followUp:l.followUp || "not_contacted",submittedAtMs:l.submittedAtMs || 0,
      sentAtMs:l.sentAtMs || 0,errorCode:String(l.errorCode || ""),
      errorMessage:failed ? failureExplanation(l.errorCode) : state === "unknown" ? failureExplanation("meta_outcome_unknown") : "",
      // A suppressed unsent lead must never look eligible to launch in the UI.
      ...(suppressed.has(d.id) && l.state === "pending" ? {state:"opted_out"} : {}) };
  });
}
function totals(leads) {
  const c = {imported:leads.length,sent:0,delivered:0,read:0,completed:0,qualified:0,advancePaid:0,
    failed:0,unknown:0,optedOut:0,sending:0,pending:0,awaitingDelivery:0};
  for(const l of leads) {
    if(l.sentAtMs)c.sent++;
    if(["delivered","read"].includes(l.deliveryStatus))c.delivered++;
    if(l.deliveryStatus==="read")c.read++;
    if(l.submittedAtMs)c.completed++;
    if(["priority","ready"].includes(l.category))c.qualified++;
    if(l.followUp==="advance_paid")c.advancePaid++;
    if(l.state==="failed" || l.deliveryStatus==="failed")c.failed++;
    if(l.state==="unknown")c.unknown++;
    if(l.optedOut || l.state==="opted_out")c.optedOut++;
    if(l.state==="sending")c.sending++;
    if(l.state==="pending")c.pending++;
    if(l.sentAtMs && !["delivered","read","failed"].includes(l.deliveryStatus))c.awaitingDelivery++;
  }
  return c;
}
function exportSelection(leads, scope) {
  if(!["all","qualified","completed"].includes(scope)) throw new Error("invalid_input");
  return leads.filter(l=>scope==="all" || (scope==="completed" ? !!l.submittedAtMs : ["priority","ready"].includes(l.category)));
}
module.exports={failureExplanation,displayState,projectLeads,totals,exportSelection};
