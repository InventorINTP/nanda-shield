/**
 * rules.js — the offline rule lexicons used by the Instant Demo engine.
 * Scout, Critic and Guard intentionally use DIFFERENT rule sets so that the
 * network finds things no single pass would (and removes things a single pass over-flags).
 * English + a few Korean keywords.
 */

export const CATEGORY_LABELS = {
  'auto-renewal': 'Auto-renewal',
  'auto-charge': 'Automatic charge',
  'cancellation-penalty': 'Cancellation penalty',
  'price-escalation': 'Unilateral price change',
  'unilateral-change': 'Unilateral term change',
  'liability-cap': 'Liability cap',
  'arbitration-waiver': 'Arbitration / class-action waiver',
  'guaranteed-returns': 'Guaranteed returns',
  'yield-projection': 'Yield projection',
  'capital-protection': 'Capital-protection claim',
  'performance-claim': 'Past-performance claim',
  'fee-stack': 'Stacked fees',
  'lock-in': 'Lock-in / exit charge',
  'hidden-fees': 'Open-ended fees',
  'data-sharing': 'Third-party data sharing',
  'broad-consent': 'Broad consent',
  retention: 'Open-ended retention',
  'refund-policy': 'No refunds',
  'data-loss-disclaimer': 'Data-loss disclaimer',
  'pressure-tactic': 'Pressure tactic',
  'unverifiable-endorsement': 'Unverifiable endorsement',
  'withdrawal-friction': 'Withdrawal friction',
  'irrevocable-license': 'Irrevocable licence',
  'liquidity-risk': 'Discretionary liquidity',
  'sensitive-data': 'Sensitive data',
  'consent-bundling': 'Bundled consent',
  'cross-border': 'Cross-border transfer',
  'purpose-vague': 'Vague purpose',
  'presumed-consent': 'Presumed consent',
};

export const label = (c) => CATEGORY_LABELS[c] || c.replace(/-/g, ' ');

/** Categories that belong to the same family are de-duplicated / corroborated per clause. */
export const FAMILY = {
  'data-sharing': 'privacy',
  'broad-consent': 'privacy',
  retention: 'privacy',
  'sensitive-data': 'privacy',
  'consent-bundling': 'privacy',
  'cross-border': 'privacy',
  'purpose-vague': 'privacy',
  'presumed-consent': 'privacy',
  'withdrawal-friction': 'privacy',
};
export const familyOf = (c) => FAMILY[c] || c;

/** Finding categories that make a nearby "mitigating" clause ineffective (R4). */
export const UNDERMINERS = new Set(['withdrawal-friction', 'unilateral-change', 'presumed-consent', 'hidden-fees', 'consent-bundling']);

const SENSITIVE = /\b(?:biometric|health|medical|genetic|precise location|geolocation|location data|contacts?|address book|financial (?:data|information)|income|net worth|credit (?:score|history)|device identifiers?|sexual|religio\w+|political)\b/gi;
export const countSensitive = (s) => new Set((s.match(SENSITIVE) || []).map((x) => x.toLowerCase())).size;
export const SENSITIVE_RE = SENSITIVE;

/* ---------------------------------------------------------------- SCOUT */

export const SCOUT_RULES = [
  {
    category: 'auto-renewal',
    pattern: /\b(?:auto(?:matically)?[- ]?renew\w*|renews?\s+automatically|automatic renewal|evergreen)\b|자동\s?(?:갱신|연장)/i,
    base: 3,
    adjust: (t) => {
      const m = /(\d{2,3})\s*(?:\(\d+\)\s*)?days?/i.exec(t);
      return m && Number(m[1]) >= 60 ? 1 : 0;
    },
    confidence: 0.8,
    strong: /(?:at least|no (?:less|fewer) than|not less than)\s+\d+\s+days/i,
    claim: 'Renews automatically; the opt-out window is easy to miss and long notice periods lock you in.',
    recommendation: 'Ask for a renewal reminder and a short (30-day or less) non-renewal notice window.',
  },
  {
    category: 'cancellation-penalty',
    pattern: /(?:early[- ]termination (?:fee|charge)|termination fee|cancell?ation (?:fee|charge|penalty)|liquidated damages|(?:pay|owe)[^.]{0,60}(?:remainder|remaining)[^.]{0,30}(?:term|fees|period))|위약금|해지\s?수수료/i,
    base: 4,
    adjust: (t) => (/(?:100%|remainder|remaining|all)/i.test(t) ? 1 : 0),
    confidence: 0.85,
    strong: /(?:100%|remainder|remaining)/i,
    claim: 'Leaving early triggers a large payment, so exit is expensive.',
    recommendation: 'Ask to cap the exit charge (e.g. to a few months of fees) or waive it when terms change.',
  },
  {
    category: 'price-escalation',
    pattern: /\b(?:may|can|reserves? the right to|will)\s+(?:increase|raise|change|adjust|modify)\s+(?:the\s+)?(?:fees?|prices?|pricing|rates?|charges?)\b/i,
    base: 3,
    adjust: (t) => (/(?:at any time|sole discretion|without (?:prior )?notice)/i.test(t) ? 1 : 0),
    confidence: 0.8,
    strong: /(?:at any time|sole discretion|without (?:prior )?notice|\b\d{1,2}\s+days?['’]?\s+notice)/i,
    claim: 'The provider can raise prices unilaterally during the term.',
    recommendation: 'Ask for a price cap or the right to terminate without penalty after any increase.',
  },
  {
    category: 'unilateral-change',
    pattern: /\b(?:modify|amend|change|update|revise)\s+(?:these|this|the)\s+(?:terms|agreement|policy|policies)[^.]{0,80}(?:sole discretion|at any time|without (?:prior )?notice|by posting)|continued use[^.]{0,40}(?:constitutes|means|signifies)\s+(?:your\s+)?(?:acceptance|consent|agreement)/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.75,
    strong: /(?:sole discretion|without (?:prior )?notice|by posting)/i,
    claim: 'Terms can change without your active agreement; staying is treated as acceptance.',
    recommendation: 'Require advance written notice of material changes and a free right to exit.',
  },
  {
    category: 'auto-charge',
    pattern: /\b(?:automatically|auto)[- ]?(?:charged|billed|debited)\b|(?:card|account|payment method)[^.]{0,40}automatically\s+(?:charged|billed)|charged automatically/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.6,
    strong: /\bwithout (?:further )?(?:notice|consent|confirmation)\b/i,
    claim: 'Payments are taken automatically from your card or account.',
    recommendation: 'Ask for payment reminders and an easy way to stop automatic charges.',
  },
  {
    category: 'liability-cap',
    pattern: /(?:total|aggregate|maximum)\s+liability[^.]{0,80}(?:shall not exceed|is limited to|limited to|capped)|disclaims?\s+all\s+(?:warranties|liability)|in no event shall[^.]{0,80}liable/i,
    base: 4,
    adjust: () => 0,
    confidence: 0.75,
    strong: /(?:USD|\$|€)\s?\d{1,3}(?!\d)(?!,\d)/i,
    claim: 'Provider liability is capped far below any realistic loss.',
    recommendation: 'Ask for a cap tied to fees paid (at least 12 months) with carve-outs for gross negligence and data breaches.',
  },
  {
    category: 'arbitration-waiver',
    pattern: /(?:binding (?:individual )?arbitration|waive[sd]?[^.]{0,60}(?:class action|jury trial|right to sue)|class[- ]action waiver)/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.8,
    strong: /waive/i,
    claim: 'You give up the right to go to court or join a class action.',
    recommendation: 'Ask for an opt-out window or small-claims carve-out.',
  },
  {
    category: 'guaranteed-returns',
    pattern: /(?:guarantee[sd]?\s+(?:monthly |annual |daily |weekly |fixed )?(?:returns?|profits?|income|yield|gains?)|(?:risk[- ]free|no[- ]risk|zero risk|without risk)|(?:returns?|profits?|yield)\s+(?:are|is)\s+guaranteed|assured (?:returns?|profit))|원금\s?보장|수익\s?보장|확정\s?수익/i,
    base: 5,
    adjust: () => 0,
    confidence: 0.9,
    strong: /(?:guarantee|risk[- ]free|no risk)/i,
    claim: 'Promises guaranteed or risk-free returns — a classic red flag for misleading investment marketing.',
    recommendation: 'Demand the legal basis of any guarantee and the entity that backs it, in writing.',
  },
  {
    category: 'yield-projection',
    pattern: /\b(?:target|expected|projected|anticipated|up to|as high as)\b[^.]{0,40}\b(?:yield|returns?|income|profit|interest)\b[^.]{0,20}\d+(?:\.\d+)?\s?%|\b\d+(?:\.\d+)?\s?%\s+(?:annual|yearly|monthly|p\.a\.)\s+(?:yield|returns?|interest)/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.6,
    strong: /(?:fixed|certain|assured)/i,
    claim: 'Headline yield figure may be read as a promise.',
    recommendation: 'Ask how the figure is calculated and what the realised range has been.',
  },
  {
    category: 'capital-protection',
    pattern: /(?:capital|principal|investment|deposit)\s+(?:is|are|will be|remains?)\s+(?:fully\s+|100%\s+)?(?:protected|safe|secure|guaranteed|preserved)|(?:fully|100%)\s+(?:protected|capital[- ]protected)|capital[- ]protected|principal[- ]protected/i,
    base: 5,
    adjust: () => 0,
    confidence: 0.85,
    strong: /(?:fully|100%)\s+protected|(?:capital|principal)\s+is\s+(?:fully\s+)?protected/i,
    claim: 'Claims your capital is protected without stating a legally enforceable guarantee.',
    recommendation: 'Ask who guarantees the capital, under what conditions, and request the guarantee document.',
  },
  {
    category: 'performance-claim',
    pattern: /(?:past|historical|previous)\s+performance[^.]{0,60}(?:demonstrates?|proves?|shows?|guarantees?|ensures?|reliab)|(?:delivered|achieved|returned)\s+\d+(?:\.\d+)?\s?%[^.]{0,40}(?:every|each|consistently|in a row)/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.7,
    strong: /(?:demonstrates?|proves?|guarantees?|ensures?)/i,
    claim: 'Presents past performance as evidence of future reliability.',
    recommendation: 'Ask for audited multi-year performance including losing periods.',
  },
  {
    category: 'fee-stack',
    pattern: /(?:management|performance|incentive|subscription|redemption|exit|early[- ]redemption|withdrawal)\s+(?:fee|charge)s?[^.]{0,80}\d+(?:\.\d+)?\s?%/i,
    base: 3,
    adjust: (t) => ((t.match(/(?:management|performance|incentive|subscription|redemption|exit|early[- ]redemption|withdrawal)\s+(?:fee|charge)/gi) || []).length >= 2 ? 1 : 0),
    confidence: 0.75,
    strong: /\d+(?:\.\d+)?\s?%[^.]{0,60}\d+(?:\.\d+)?\s?%/i,
    claim: 'Several fees stack on top of each other and erode the advertised return.',
    recommendation: 'Ask for a total-cost illustration over 1, 3 and 5 years.',
  },
  {
    category: 'lock-in',
    pattern: /(?:lock[- ]?in|lock-up|early redemption|redemption charge|surrender (?:charge|fee)|minimum (?:holding|term)|first \d+ months)/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.7,
    strong: /(?:early redemption|redemption charge|surrender)/i,
    claim: 'Exiting early costs money, which locks your funds in.',
    recommendation: 'Ask for the exact exit-charge schedule and any liquidity gates.',
  },
  {
    category: 'hidden-fees',
    pattern: /(?:additional|other|miscellaneous|administrative|service)\s+(?:fees?|charges?)\s+(?:may|will)\s+apply|fees?\s+(?:are|is)\s+subject to change/i,
    base: 3,
    adjust: () => 0,
    confidence: 0.6,
    strong: /without notice/i,
    claim: 'Fees are open-ended — you cannot know the full cost up front.',
    recommendation: 'Ask for a complete fee schedule.',
  },
  {
    category: 'data-sharing',
    pattern: /\b(?:share|sell|disclose|provide|transfer|license|rent)\b[^.]{0,80}\b(?:third[- ]part(?:y|ies)|affiliates?|partners?|advertisers?|data brokers?|marketing (?:partners|companies))|제3자\s?(?:에게\s?)?(?:제공|공유)/i,
    base: 4,
    adjust: (t) => (/(?:data brokers?|advertisers?|\bsell\b)/i.test(t) ? 1 : 0),
    confidence: 0.75,
    strong: /(?:data brokers?|advertisers?|worldwide|any third part)/i,
    claim: 'Personal data is passed on to other companies.',
    recommendation: 'Ask for a named list of recipients and a separate opt-in for marketing use.',
  },
  {
    category: 'broad-consent',
    pattern: /(?:by|upon)\s+(?:ticking|checking|clicking|selecting|signing|using|accessing|continuing)[^.]{0,80}(?:you|user|customer)\s+(?:hereby\s+)?(?:consent|agree|authori[sz]e|acknowledge)|(?:you|user)\s+(?:hereby\s+)?consent[s]?\s+to[^.]{0,40}(?:collection|processing|use)/i,
    base: 3,
    adjust: (t) => (countSensitive(t) >= 2 ? 1 : 0),
    confidence: 0.75,
    strong: /(?:precise location|health|biometric|contacts)/i,
    claim: 'One tick or signature covers wide data collection, including sensitive categories.',
    recommendation: 'Ask for granular, purpose-specific consent that can be declined without losing the service.',
  },
  {
    category: 'retention',
    pattern: /(?:retain|keep|store)\w*[^.]{0,60}(?:as long as (?:we|the company|provider) (?:consider|deem|see)|indefinitely|perpetual(?:ly)?|for an unlimited|even after|after (?:your )?account (?:deletion|closure|termination))/i,
    base: 4,
    adjust: () => 0,
    confidence: 0.75,
    strong: /(?:after (?:your )?account (?:deletion|closure|termination)|indefinitely|even after)/i,
    claim: 'Data is kept without a defined limit, even after you leave.',
    recommendation: 'Ask for a fixed retention period and deletion on request.',
  },
];

/* --------------------------------------------------------------- CRITIC */
/** Issues Scout does not look for. */
export const CRITIC_MISSED_RULES = [
  {
    category: 'refund-policy',
    pattern: /\bnon[- ]?refundable\b|\bno refunds?\b|(?:will|shall) not be refunded/i,
    severity: 3,
    confidence: 0.8,
    claim: 'Fees cannot be recovered even if the service fails or you cancel.',
    recommendation: 'Ask for pro-rata refunds on termination for cause or service failure.',
  },
  {
    category: 'data-loss-disclaimer',
    pattern: /(?:not|no)\s+(?:be\s+)?(?:liable|responsible)[^.]{0,80}(?:loss of (?:data|customer data|content)|data loss)/i,
    severity: 4,
    confidence: 0.8,
    claim: 'Provider disclaims responsibility for losing your data.',
    recommendation: 'Ask for backup / recovery commitments and breach-notification duties.',
  },
  {
    category: 'pressure-tactic',
    pattern: /(?:limited (?:time|seats?|spots?|offer)|act now|only \d+ (?:seats?|spots?|places?) (?:left|remaining)|(?:within|in the next)\s+\d+\s+(?:hours?|minutes?)|exclusive offer expires)/i,
    severity: 3,
    confidence: 0.75,
    claim: 'Artificial urgency is used to stop you from reading or comparing.',
    recommendation: 'Do not decide under a deadline set by the seller; ask for a cooling-off period.',
  },
  {
    category: 'unverifiable-endorsement',
    pattern: /(?:endorsed by|recommended by|trusted by|as seen (?:on|in)|award[- ]winning)[^.]{0,60}(?:experts?|leading|top|best|\d+\s+(?:million|thousand))/i,
    severity: 2,
    confidence: 0.6,
    claim: 'Endorsement is vague and cannot be checked.',
    recommendation: 'Ask who endorsed it, when, and whether they were paid.',
  },
  {
    category: 'withdrawal-friction',
    pattern: /(?:withdraw|revoke|opt[- ]out|cancel)[^.]{0,80}(?:registered (?:mail|post)|notari[sz]ed|by fax|in person|signed letter|written request sent to)/i,
    severity: 3,
    confidence: 0.8,
    claim: 'Withdrawing is technically allowed but deliberately hard to do.',
    recommendation: 'Ask for withdrawal by the same channel used to give consent (e.g. one click).',
  },
  {
    category: 'irrevocable-license',
    pattern: /(?:perpetual|irrevocable)[^.]{0,40}(?:licen[sc]e)[^.]{0,60}(?:content|data|materials?)/i,
    severity: 4,
    confidence: 0.8,
    claim: 'Grants a permanent, non-cancellable licence over your content or data.',
    recommendation: 'Limit the licence to service delivery and end it on termination.',
  },
  {
    category: 'liquidity-risk',
    pattern: /(?:withdrawals?|redemptions?)[^.]{0,60}(?:sole discretion|may be (?:delayed|suspended|gated)|at our discretion)/i,
    severity: 3,
    confidence: 0.75,
    claim: 'You may not be able to get your money out when you want to.',
    recommendation: 'Ask for explicit redemption timelines and gate conditions.',
  },
];

/** Mitigating language per category, tested in same-clause / nearby / elsewhere scopes. */
export const MITIGATORS = {
  'auto-renewal': [
    /(?:cancel|terminate|opt out)[^.]{0,40}(?:at any time|anytime|without (?:penalty|fee|charge))/i,
    /(?:reminder|notif\w+)[^.]{0,60}(?:before|prior to)\s+(?:the\s+)?(?:renewal|end|expir)/i,
  ],
  'auto-charge': [
    /unless you cancel/i,
    /(?:reminder|notice|notif\w*)[^.]{0,50}(?:before|prior)/i,
    /cancel(?:l?ed)?[^.]{0,20}(?:at any time|anytime|free of charge|without (?:charge|penalty))/i,
  ],
  'cancellation-penalty': [/(?:fee|charge|penalty)[^.]{0,30}(?:waived|does not apply|not apply|not charged)/i, /without (?:penalty|fee|charge)/i, /pro[- ]?rat\w+ refund/i],
  'price-escalation': [/(?:not|never)[^.]{0,30}increase/i, /(?:capped|cap)[^.]{0,30}\d+\s?%/i, /(?:right|option) to (?:terminate|cancel)[^.]{0,60}(?:increase|change)/i],
  'unilateral-change': [/(?:material|significant)\s+changes?[^.]{0,60}(?:notice|notify|email)|(?:notify|notice)[^.]{0,40}(?:of|about)\s+(?:any\s+)?(?:material\s+)?(?:changes|modifications|updates)/i, /right to (?:terminate|cancel|reject)/i],
  'liability-cap': [/(?:except|excluding|does not (?:limit|exclude)|nothing in[^.]{0,40}(?:limits?|excludes?))[^.]{0,60}(?:gross negligence|willful|fraud|death|personal injury)/i, /fees paid[^.]{0,40}(?:12|twelve)\s+months/i],
  'arbitration-waiver': [/(?:opt[- ]out|may opt out)[^.]{0,40}(?:arbitration|within\s+\d+\s+days)/i, /small claims/i],
  'guaranteed-returns': [/not\s+guarantee|no guarantee|not guaranteed/i],
  'yield-projection': [/not\s+(?:a\s+)?guarant(?:ee|eed)|no guarantee|may be lower|may vary|not assured|subject to (?:market|change)|not indicative|illustrative|hypothetical/i, /\b(?:target|expected|projected|estimate[ds]?|illustrative)\b/i],
  'capital-protection': [/(?:discretionary|not\s+a\s+guarantee|not guaranteed|may lose|lose (?:some or all|all|part)|no guarantee|not (?:insured|protected))/i],
  'fee-stack': [/(?:waived|rebated|refunded)/i],
  'data-sharing': [
    /(?:never|not)\s+(?:sell|share|disclose)[^.]{0,80}(?:without|unless|except)\s+(?:your\s+)?(?:separate |explicit |prior |express )?(?:opt[- ]in|consent|permission)/i,
    /\b(?:aggregated|de-?identified|anonymi[sz]ed)\b/i,
  ],
  retention: [/(?:delete|erase)[^.]{0,40}(?:within\s+\d+\s+days|upon request)/i, /withdraw\w*[^.]{0,30}(?:consent)?[^.]{0,30}at any time/i],
  'broad-consent': [/(?:separately|individually|granular|each purpose)[^.]{0,40}(?:consent|opt)/i],
};

/** Compound-risk escalations. `when` receives (findings, docText). */
export const ESCALATIONS = [
  {
    category: 'auto-renewal',
    when: (all, doc, f) => all.some((x) => x.category === 'cancellation-penalty') && [...String(f?.quote || doc).matchAll(/(\d{2,3})\s*(?:\(\d+\)\s*)?days?/gi)].some((m) => Number(m[1]) >= 60),
    reason: 'Compound lock-in: a long non-renewal notice window combined with a termination payment.',
  },
  {
    category: 'lock-in',
    when: (all) => all.some((f) => f.category === 'fee-stack') && all.some((f) => f.category === 'liquidity-risk'),
    reason: 'Exit charge + stacked fees + discretionary withdrawals form a liquidity trap.',
  },
  {
    category: 'retention',
    when: (all, doc) => countSensitive(doc) >= 2,
    reason: 'Open-ended retention of sensitive categories (health / location / contacts) raises the stakes.',
  },
];

/* ---------------------------------------------------------------- GUARD */

export const GUARD_RULES = [
  {
    category: 'data-sharing',
    pattern: SCOUT_RULES.find((r) => r.category === 'data-sharing').pattern,
    severity: (t) => (/\b(?:aggregated|de-?identified|anonymi[sz]ed)\b/i.test(t) ? 2 : /(?:data brokers?|advertisers?|\bsell\b)/i.test(t) ? 5 : 4),
    confidence: 0.8,
    claim: 'Personal data leaves the first-party relationship.',
    recommendation: 'Request a named recipient list and a separate opt-in.',
  },
  {
    category: 'retention',
    pattern: SCOUT_RULES.find((r) => r.category === 'retention').pattern,
    severity: () => 4,
    confidence: 0.8,
    claim: 'No defined retention limit.',
    recommendation: 'Request a fixed retention period and deletion on request.',
  },
  {
    category: 'sensitive-data',
    pattern: /\b(?:collect|process|use|access|gather)\w*[^.]{0,80}\b(?:biometric|health|medical|genetic|precise location|geolocation|contacts?|address book|financial (?:data|information)|income|net worth|credit (?:score|history)|device identifiers?)\b/i,
    severity: (t) => (countSensitive(t) >= 3 ? 4 : 3),
    confidence: 0.75,
    claim: 'Sensitive data categories are collected or processed.',
    recommendation: 'Ask why each sensitive category is needed and whether it can be optional.',
  },
  {
    category: 'consent-bundling',
    pattern: /(?:consent|agree(?:ment)?|acceptance)\s+(?:is|are)\s+(?:a\s+)?(?:condition|requirement|required|mandatory|prerequisite)|(?:if you|should you)\s+do not\s+(?:agree|consent|accept)[^.]{0,80}(?:cannot|unable|may not|will not be able|not be able)[^.]{0,40}(?:use|access)/i,
    severity: () => 4,
    confidence: 0.85,
    claim: 'Consent is tied to using the service, so it is not freely given.',
    recommendation: 'Separate optional processing (marketing, analytics) from what is strictly necessary.',
  },
  {
    category: 'cross-border',
    pattern: /(?:transfer(?:red)?|stor(?:ed|e)|process(?:ed)?)[^.]{0,60}(?:any country|outside (?:your|the) (?:country|EEA|EU|jurisdiction)|worldwide|overseas|international)[^.]{0,60}(?:without|no)\s+(?:additional\s+)?(?:safeguards?|protections?)|without (?:additional )?safeguards/i,
    severity: () => 3,
    confidence: 0.75,
    claim: 'Data may move to any country with no stated safeguards.',
    recommendation: 'Ask which countries, and what contractual safeguards apply.',
  },
  {
    category: 'presumed-consent',
    pattern: /(?:pre[- ]?(?:ticked|checked|selected)|opt[- ]out by default|deemed to have (?:consented|agreed))/i,
    severity: () => 3,
    confidence: 0.7,
    claim: 'Consent is presumed rather than actively given.',
    recommendation: 'Require an affirmative opt-in action.',
  },
  {
    category: 'purpose-vague',
    pattern: /(?:any|other)\s+(?:business\s+)?purposes?\b|(?:such other purposes|as we see fit|for (?:our )?(?:business|legitimate) (?:purposes|interests))/i,
    severity: () => 2,
    confidence: 0.5,
    claim: 'Purpose of processing is open-ended.',
    recommendation: 'Ask for an exhaustive list of purposes.',
  },
];

/* ---------------------------------------------------------------- ASKS */

export const ASKS = {
  'auto-renewal': 'Please add a renewal reminder at least 30 days before the deadline and shorten the non-renewal notice window.',
  'cancellation-penalty': 'Please cap or remove the early-termination payment, or waive it if you change the terms or price.',
  'price-escalation': 'Please cap annual price increases and allow penalty-free termination after any increase.',
  'unilateral-change': 'Please require written notice of material changes with a free exit right.',
  'auto-charge': 'Please send a reminder before each automatic charge and give a simple way to stop it.',
  'liability-cap': 'Please link the liability cap to fees paid (12+ months) and carve out gross negligence and data breaches.',
  'arbitration-waiver': 'Please add an opt-out period for the arbitration / class-action waiver.',
  'guaranteed-returns': 'Please name the legal entity guaranteeing the return and provide the guarantee document.',
  'yield-projection': 'Please explain how the headline yield is calculated and show the realised range.',
  'capital-protection': 'Please show exactly who protects the capital, under which conditions, and in what document.',
  'performance-claim': 'Please provide audited multi-year performance including negative periods.',
  'fee-stack': 'Please provide a total-cost illustration (all fees) over 1, 3 and 5 years.',
  'lock-in': 'Please provide the full exit-charge schedule and any redemption gates.',
  'hidden-fees': 'Please provide a complete fee schedule.',
  'data-sharing': 'Please list every recipient of my data and make marketing sharing a separate opt-in.',
  'broad-consent': 'Please split this consent into separate, optional purposes.',
  retention: 'Please state a fixed retention period and delete my data on request.',
  'refund-policy': 'Please allow pro-rata refunds when the service fails or the contract ends for cause.',
  'data-loss-disclaimer': 'Please commit to backup/recovery and breach-notification obligations.',
  'pressure-tactic': 'Please give me a cooling-off period instead of a deadline.',
  'unverifiable-endorsement': 'Please identify who endorsed this and whether they were compensated.',
  'withdrawal-friction': 'Please let me withdraw consent through the same channel I gave it (e.g. one click).',
  'irrevocable-license': 'Please limit the licence to delivering the service and end it on termination.',
  'liquidity-risk': 'Please state redemption timelines and the exact conditions for suspending withdrawals.',
  'sensitive-data': 'Please justify each sensitive data category and make non-essential ones optional.',
  'consent-bundling': 'Please make non-essential processing optional so the service works without it.',
  'cross-border': 'Please name the destination countries and the safeguards that apply.',
  'presumed-consent': 'Please require an active opt-in instead of pre-ticked boxes.',
  'purpose-vague': 'Please list the specific purposes of processing.',
};
