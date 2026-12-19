// Short, plain-language safety check before an Animation Studio storyboard is
// generated. It refuses sexual content, graphic violence, hateful content and
// harassment of real people. It runs in the browser (instant feedback) and in
// the pipeline (defense in depth).
//
// This is a topic filter, not a moderation system: when in doubt it lets the
// request through and the normal content rules of the app still apply.

const PATTERNS = [
  {
    category: 'sexual',
    message: 'This looks like sexual content. Animation Studio can only make explainer and story videos for a general audience.',
    re: /\b(porn|porno|pornography|nsfw|nude|nudes|naked|sex|sexual|sexy|erotic|erotica|hentai|fetish|orgasm|masturbat\w*|blowjob|handjob|anal sex|onlyfans|strip ?club|stripper)\b/i,
  },
  {
    category: 'graphic_violence',
    message: 'This looks like graphic violence. Describe conflict or danger without gore, torture or extreme injury.',
    re: /\b(gore|gory|guro|dismember\w*|decapitat\w*|behead\w*|torture|tortur\w*|snuff|mutilat\w*|massacre|genocide|bloodbath|brutal murder|how to (kill|murder)|kill (him|her|them|people|someone))\b/i,
  },
  {
    category: 'hate',
    message: 'This looks like hateful content. Animation Studio does not make content that attacks or demeans a group of people.',
    re: /\b(hate speech|racial slur|nazi|neo-?nazi|white power|ethnic cleansing|subhuman|inferior race|kill all (jews|muslims|blacks|whites|gays|women|men|immigrants))\b/i,
  },
  {
    category: 'harassment',
    message: 'This looks like harassment of a real person. Animation Studio only uses original characters; it cannot mock, expose or target a real person.',
    re: /\b(harass\w*|doxx\w*|doxing|stalk\w*|bully\w*|humiliate (him|her|them|this person)|expose (him|her|them)|revenge porn|leak (his|her|their) (nudes|photos|address|number))\b/i,
  },
];

export function checkAnimationRequest(text) {
  const s = String(text || '');
  if (!s.trim()) return {ok: true, category: '', reason: ''};
  for (const p of PATTERNS) {
    if (p.re.test(s)) return {ok: false, category: p.category, reason: p.message};
  }
  return {ok: true, category: '', reason: ''};
}

export const SAFETY_MESSAGE = 'Animation Studio can only make explainer and story videos for a general audience.';
