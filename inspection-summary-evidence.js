// A shutter cue may label a photo without saying anything about its condition.
// Apply these checks to summary candidates only. Keep the original notes intact.
const water = /\b(?:leak\w*|drips?|dripping|dripped|ruptur\w*|burst|overflow\w*|flood\w*|frozen|puddles?|pooling|standing water|water (?:on|under|in|at|behind)|moisture(?! meter\b)|wet|dry|damp\w*|soaked|saturat\w*|swollen|swell\w*|warp\w*|buckl\w*|soft|rot(?:ten|ted)?|mold|mildew|microbial|odor)\b/i;
const condition = /\b(?:damag\w*|undamaged|unaffected|loss|failed|failure|broken|broke|stain\w*|discolor\w*|corro\w*|rust\w*|delaminat\w*|crack\w*|dents?|dented|denting|chip(?:s|ped|ping)?|peel\w*|missing|absent|intact|loose|torn|punctur\w*|impact\w*|wear|deteriorat\w*|scorch\w*|burn\w*|charred|smoke|soot|hits? per (?:test )?square)\b/i;
const work = /\b(?:repair\w*|replac\w*|remov\w*|install\w*|detach\w*|reset|mitigat\w*|extract\w*|shut off|turned off|inspected|tested|measured)\b/i;
const qualification = /\b(?:inaccessible|unable|could not|couldn['’]t|not (?:visible|inspected|accessible|tested|working|confirmed)|access (?:limited|denied)|inconclusive|unconfirmed|uncertain|stopped working)\b/i;
const measurement = /(?:\d|[¼½¾⅛⅜⅝⅞]|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|half|quarter))\s*(?:[′″"'%°]|(?:inches|inch|feet|foot|percent|degrees|layers?|mm|cm|in|ft|sf|lf|sq|linear|square|ea)\b)|\b(?:reading|reads?|measures?|dimensions?|width|height|length|moisture|meter)\b[^.!?]*\d/i;
const construction = /\b(?:painted|textured|smooth|aluminum|vinyl|plastic|copper|braided|plywood|particle ?board|mdf|pvc|pex|porcelain|ceramic|granite|marble|laminate|hardwood|dovetail\w*|orange peel|knockdown|single layer)\b/i;
const subject = /\b(?:wall\w*|drywall|floor\w*|tile\w*|carpet\w*|ceiling|trim|baseboard\w*|casing|vanity|cabinet\w*|drawer\w*|hinge\w*|counter\w*|sink|pipe\w*|plumbing|supply line|faucet|valve|toilet|tub|shower|door\w*|window\w*|siding|gutter\w*|downspout\w*|roof\w*|shingle\w*|underlayment|flashing|hvac)\b/i;
const plumbing = /\b(?:supply (?:line|hose)|shut[ -]?off valve|p[ -]?trap|drain pipe)\b/i;
const description = /\b(?:has|have|had|with|made of|consists? of|is|are|was|were|appears?|feels?|found|present|none|no|without)\b/i;
const camera = /\b(?:photos?|photographs?|pictures?|shots?|overviews?|close[ -]?ups?|camera|recording|dictat\w*|microphone|tape measure)\b/i;
const photoIntro = /^(?:(?:and|now|okay)[, ]+)*(?:(?:here|this|there)(?:['’]s| is| are)\s+|(?:i['’]m |i am )?(?:taking|take|i took)\s+)?(?:an? |the |some |my )?(?:overview |close[ -]?up )?(?:photos?|pictures?|shots?|close[ -]?ups?) of\s+/i;
const leadIn = /^(?:(?:and|now|okay)[, ]+)*(?:(?:here|this|that)(?:['’]s| is| are)|i (?:observed|noted|recorded)(?: the presence of)?|i['’]m (?:in|at))\s+/i;

function summaryPhrase(raw, field, opening) {
    const text = raw.trim()
        .replace(/^(?:i recorded )?["'“‘]?(got|um|uh|okay|yeah)(?:[, ]+\1)+["'”’]?[, ]+/i, '')
        .replace(/^(?:(?:um+|uh+|okay|ok|yeah)[, ]+)+/i, '')
        .replace(/[, ]+(?:um+|uh+|okay|got got)(?=[.!?]*$)/i, '')
        .replace(photoIntro, '').trim();
    const detail = text.replace(leadIn, '').replace(/^[“‘"']+|[”’"'.!?, ]+$/g, '').trim();
    if (!detail || /^(\w+)(?:[,\s]+\1)+$/i.test(detail)) return '';
    if (opening && /\b(?:water|hail|wind|fire|storm|flood|theft|smoke|loss)\b/i.test(detail)) return text;
    if (water.test(detail) || condition.test(detail) || measurement.test(detail)) return text;
    if (camera.test(detail)) return '';
    if (work.test(detail) || qualification.test(detail) || construction.test(detail)) return text;
    if (subject.test(detail) && /\b(?:(?:re)?paint|prime|refinish|clean|seal|feet|foot|lf|sf)\b/i.test(detail)) return text;
    if (!/\s/.test(detail)) return '';
    if (subject.test(detail) && description.test(detail)) return text;
    // A specific fixture and location establish the scope of the inspection.
    // Documenting a supply line by itself does not establish a leak.
    if (plumbing.test(detail) && /\b(?:sink|vanity|cabinet|toilet|tub|shower)\b/i.test(detail)) {
        const label = /^(?:the )?((?:bathroom )?(?:vanity )?(?:sink|toilet|tub|shower)) (water supply line|supply line)$/i.exec(detail);
        if (label) return 'I documented the ' + label[2] + ' at the ' + label[1] + '.';
        return leadIn.test(text) ? 'I documented ' + detail + '.' : text;
    }
    // Manual notes and interviews can include relevant background outside
    // the inspection vocabulary. Dictation also captures casual conversation.
    return field || leadIn.test(text) ? '' : text;
}

export function summaryDetails(note) {
    const opening = note.id === 'field-capture-opening';
    const field = opening || note.dictated || note.fieldCaptureShot;
    const phrases = (note.details || '').split(/[\r\n]+|(?<=[.!?;])\s+/)
        .map(part => summaryPhrase(part, field, opening)).filter(Boolean);
    return [...new Set(phrases)].join(' ');
}

// Allow first-person grammar and the supplied location. Require the wording
// to retain the finding, and reject content added from outside the entry.
const grammar = /^(?:a|an|the|i|my|we|our|observed|noted|recorded|documented|and|of|at|in|for|to|with|is|are|was|were|has|have|had|it|this|that|there)$/i;
function contentWords(text) {
    return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
        .filter(word => !grammar.test(word)).map(word => word.replace(/(?<=[a-z]{3})s$/, ''));
}

export function supportedWording(entry, text) {
    const supplied = new Set(contentWords([entry.details, entry.component, entry.area, entry.location].join(' ')));
    const proposed = new Set(contentWords(text));
    if (!proposed.size || [...proposed].some(word => !supplied.has(word))) return false;
    const required = contentWords(entry.details);
    const missing = required.filter(word => !proposed.has(word));
    // A description can be shortened, but never to just an area or component.
    return required.length > missing.length && missing.length <= 1 &&
        !missing.some(word => condition.test(word) || water.test(word) || work.test(word) || subject.test(word));
}
