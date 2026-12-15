// Rebuild the unpriced scope from confirmed observations. The transcript stays
// intact, and a correction to the source note also corrects the next export.
const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const underHundred = `(?:${tens.join('|')})(?:[ -](?:${small.slice(1, 10).join('|')}))?|${small.join('|')}`;
const spokenNumber = new RegExp(`\\b(?:(?:${small.slice(1, 10).join('|')}) hundred(?: (?:and )?(?:${underHundred}))?|(?:${underHundred}))\\b`, 'gi');

function numberValue(phrase) {
    let value = 0;
    for (const word of phrase.toLowerCase().split(/[ -]/)) {
        if (word === 'hundred') value *= 100;
        else if (word !== 'and') value += small.includes(word) ? small.indexOf(word) : (tens.indexOf(word) + 2) * 10;
    }
    return String(value);
}

// Counts are distinct from nominal dimensions such as "three inch baseboard".
const countedItem = /\b(\d+) (?=(?:(?:damaged|gutter|exterior|interior|leaking) )*(?:splash[ -]?guards?|downspouts?|doors?|windows?|screens?|hinges?|shingles?|outlets?|fixtures?|sinks?|toilets?|faucets?|vanities|cabinets?)\b)/gi;

const fractions = { '¼': '1/4', '½': '1/2', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };

function normalizeSpeech(text) {
    return text.replace(/[’‘]/g, "'").replace(/(\d),(?=\d{3}\b)/g, '$1')
        .replace(spokenNumber, numberValue)
        .replace(/[¼½¾⅛⅜⅝⅞]/g, fraction => ' ' + fractions[fraction])
        .replace(/\b(?:(\d+)[ -])?(\d+)\/(2|4|8|16|32)\b/g,
            (_, whole, part, divisor) => String(Number(whole || 0) + part / divisor))
        .replace(/(\d+) (?:and )?a half\b/gi, '$1.5')
        .replace(/(\d) point (\d)/gi, '$1.$2')
        .replace(/(\d)\s*['′]/g, '$1 LF ').replace(/(\d)\s*["″]/g, '$1 in ')
        .replace(/(\d)[ -]*(?:inches|inch|in)\b\.?/gi, '$1 in')
        .replace(/(\d)[ -]*(?:(?:square|sq)\.?[ -]*(?:feet|foot|ft)|sf)\b\.?/gi, '$1 SF')
        .replace(/(\d)[ -]*(?:(?:square|sq)\.?[ -]*(?:yards?|yds?)|sy)\b\.?/gi, '$1 SY')
        .replace(/(\d)[ -]*(?:squares?|sq)\b\.?/gi, '$1 SQ')
        .replace(/(\d)[ -]*(?:(?:(?:linea[rl]|lin)\.?[ -]*)?(?:feet|foot|ft)|lf)\b\.?/gi, '$1 LF')
        .replace(/(\d)[ -]*(?:each|items?|ea)\b\.?/gi, '$1 EA')
        .replace(/\bbase board(s?)\b/gi, 'baseboard$1').replace(/\bdry wall\b/gi, 'drywall')
        .replace(/\s+/g, ' ').trim().replace(countedItem, '$1 EA ')
        .replace(/(\d) LF (?=(?:tall|high|wide|deep|in height)\b)/gi, '$1 ft ');
}

// Inch dimensions qualify the material. Only a work quantity or a new
// instruction can start another line in an unpunctuated speech result.
const amount = /\d+(?:\.\d+)? (?:LF|SF|SQ|SY|EA)\b/;
const material = /\b(?:drywall|sheetrock|plaster|baseboards?|base mou?lding|trim|casing|walls?|ceilings?|crown molding|insulation|carpet(?:ing)?|pad(?:ding)?|floor(?:ing)?|tile|vinyl|laminate|hardwood|countertops?|cabinets?|vanity|siding|gutters?|downspouts?|soffit|fascia|shingles?|roofing|flashing|drip edge|underlayment|fencing|fence|decking|pipe|plumbing)\b/i;
const action = /remove and replace|detach and reset|prime and paint|seal and paint|repair|replace|remove|install|detach|reset|clean|paint|repaint|prime|seal|texture|patch|refinish|sand|demolish/;
const startItem = new RegExp(`\\b(?:(${action.source})\\b(?: (?:the )?${amount.source})?|${amount.source})`, 'gi');
const reference = /^xactimate(?:\s+(?:code|line item))?\s+([a-z]{3}\s+[a-z0-9][a-z0-9&+_-]{0,19})\s*(?:[,;:–—-]\s*|\s+)(.+)$/i;
const negative = /\b(?:no|not|never|without|don't|doesn't|didn't|can't|won't|wouldn't|shouldn't|maybe|might|possibly|possible|unsure|uncertain|if|unless|already|reported|said|undamaged|unaffected|intact)\b/i;
const leadIn = /(?:^|[, :]\s*)(?:okay|so|now|next|and|then|please|also|um|uh|you know|we need|need to|have to|we'll|we should|we have|i have|i need|i've got|we've got|there's|there is|there are|this is|here's|include|allow for|bedroom|bathroom|kitchen|room|hallway|elevation|slope|roof|here)[, :]*$/i;

function clauses(text, explicit) {
    const words = normalizeSpeech(text);
    // Never read the denominator of an unrecognized fraction as a quantity.
    if (negative.test(words) || /\?$|\d\s*\/\s*\d/.test(words)) return [];
    const matches = [...words.matchAll(startItem)];
    if (!matches.length) return explicit && words ? [{ subject: words, verb: '', quantity: '', unit: '' }] : [];
    const prefix = words.slice(0, matches[0].index).trim();
    if (prefix && !leadIn.test(prefix) && !/[, :]$/.test(prefix)) return [];
    const parts = [];
    let verb = '';
    for (const [index, match] of matches.entries()) {
        const end = matches[index + 1]?.index ?? words.length;
        // Preserve "replace" across joined quantities, e.g. "replace 6 LF
        // of trim and 4 LF of casing". A new sentence starts afresh.
        verb = match[1] || verb;
        const [value, unit] = amount.exec(match[0])?.[0].split(' ') || ['', ''];
        const subject = words.slice(match.index + match[0].length, end).trim()
            .replace(/^of /i, '').replace(/(?:,? (?:and )?then|,? and|,)$/i, '').trim()
            .replace(/,? (?:that(?:'s| is| are)|it's|which is|at) (?=\d+(?:\.\d+)? in\b)/i, ' · ');
        if (value && Number(value) <= 0) continue;
        // A trailing measurement belongs to the preceding instruction,
        // as in "paint baseboards, six feet".
        if (!subject && value && !match[1] && parts.length && !parts.at(-1).quantity) {
            Object.assign(parts.at(-1), { quantity: value, unit });
            continue;
        }
        if (!subject || /^(?:a|the|an|of|and|to)$/i.test(subject)) continue;
        if (!verb && !explicit && unit !== 'EA' && !material.test(subject)) continue;
        if (/\b(?:pictures?|photos?|photographs?|overviews?|camera|close[ -]?ups?|tape measure)\b/i.test(subject)) continue;
        if (/^(?:is|are|was|were|has|had|on|peeling|chipped|color|damage|looks?|appears?)\b/i.test(subject)) continue;
        if (!explicit && !value && /^(?:paint|clean|texture|seal|patch|sand)$/i.test(verb) &&
            !material.test(subject) && !/\b(?:doors?|windows?|frames?|screens?|porch|shutters?|deck|surfaces?|concrete)\b/i.test(subject)) continue;
        if (!verb && /\b(?:is|are|was|were|long|away|from|above|below|dimension|measurement)\b/i.test(subject)) continue;
        parts.push({ verb, subject, quantity: value, unit });
    }
    return parts;
}

function splashguard(note, description) {
    return /^replace\s+(?:\d+\s+(?:EA\s+)?)?(?:(?:the|damaged|gutter)\s+)*splash[ -]?guards?\b/i.test(description) &&
        (note.component === 'Gutter splashguard' || /\bgutter splash[ -]?guards?\b/i.test(description));
}

// Categories describe the work. A full selector requires either a supplied
// reference or a configured match, never an inferred thickness or finish.
function categoryFor(verb, subject) {
    if (/\b(?:re)?paint\b|^prime$/i.test(verb)) return 'PNT';
    if (/\b(?:drywall|sheetrock)\b/i.test(subject)) return 'DRY';
    if (/\b(?:baseboards?|trim|casing|moldings?)\b/i.test(subject)) return 'FNC';
    return '';
}

// A follow-up finish can reuse a single matching measurement, never one
// from another section, the wrong material, or a choice of competing sizes.
const finishTarget = /^(?:the )?(?:baseboards?|walls?|ceilings?|casings?|trim)(?:,? (?:white|black|gray|grey|beige|to match|\d+ coats?))?$/i;

function finishQuantity(line, measures) {
    const part = /\b(baseboard|wall|ceiling|casing|trim)s?\b/i.exec(line.subject)?.[1].toLowerCase();
    if (!part) return;
    const unit = ['wall', 'ceiling'].includes(part) ? 'SF' : 'LF';
    if (line.unit === unit && line.category !== 'PNT' && !/^(?:remove|detach)$/i.test(line.verb)) {
        measures.set(part, measures.has(part) ? null : line);
    } else if (line.category === 'PNT' && !line.quantity && finishTarget.test(line.subject)) {
        const source = measures.get(part);
        if (source) Object.assign(line, { quantity: source.quantity, unit, measurementNoteId: source.noteId });
    }
}

function lineId(id, code, description) {
    return 'observation:' + JSON.stringify([id, JSON.stringify([code, description.toLowerCase()])]);
}

function areaFor(record, id, note) {
    const shot = note.fieldCaptureShot;
    const named = shot && record.notes?.fieldCapture?.namedSections?.find(item => item.id === shot);
    const location = named?.label || note.location || note.elevationKey || note.section || '';
    // Automatic and miscellaneous notes can span unrelated rooms.
    const area = shot && shot !== 'auto' ? shot : !shot && (note.location || note.elevationKey)
        ? JSON.stringify([note.section, location]) : id;
    return { area, location };
}

export function estimateLines(record) {
    const saved = record.notes?.xactimateLines || {};
    const lines = new Map();
    // Returning to a known section resumes its measurements, even if other
    // rooms were inspected between the two notes.
    const measuresByArea = new Map();
    for (const [id, note] of Object.entries(record.observations || {})) {
        if (note.section === 'Interview' || id === 'field-capture-opening' || note.audioPending ||
            note.audioNeedsReview || typeof note.details !== 'string') continue;
        const { area, location } = areaFor(record, id, note);
        if (!measuresByArea.has(area)) measuresByArea.set(area, new Map());
        const measures = measuresByArea.get(area);
        const details = note.details
            .replace(/\b(ft|in|sq|lin)\.(?=\s+[a-z])/gi, '$1')
            .replace(/\b(of|linear|square)\s*\n\s*/gi, '$1 ')
            .replace(/\b(baseboards?)[.,]?\s+(?=that(?:['’]s| is| are)\b)/gi, '$1 ');
        for (const raw of details.split(/\n+|(?<=[.!?;])\s+|,?\s+but\s+|,\s+(?=do not\b|don't\b)/i)) {
            const ref = reference.exec(raw.trim());
            const scope = ref?.[2].trim() || raw.trim().replace(/^scope\s*:\s*/i, '');
            const code = ref?.[1].toUpperCase().replace(/\s+/g, ' ') || '';
            // Honor whole-sentence edits and removals made by the previous editor.
            const oldCode = code || (/splash/i.test(scope) && splashguard(note, normalizeSpeech(scope)) ? 'SFG GSG' : '');
            const legacy = lineId(id, oldCode, scope);
            if (Object.hasOwn(saved, legacy)) continue;
            const explicit = !!code || /^scope\s*:/i.test(raw.trim());
            const parts = clauses(scope.replace(/[.!;]+$/, ''), explicit);
            for (const [index, part] of parts.entries()) {
                const description = [part.verb, part.subject].filter(Boolean).join(' ').replace(/^./, c => c.toUpperCase());
                const supplied = index === 0 ? code : '';
                const line = {
                    ...part, description, area, location, noteId: id,
                    code: supplied || (splashguard(note, description) ? 'SFG GSG' : ''),
                    category: categoryFor(part.verb, part.subject)
                };
                const key = lineId(id, line.code, [description, part.quantity, part.unit].join(' '));
                if (Object.hasOwn(saved, key) || lines.has(key)) continue;
                finishQuantity(line, measures);
                lines.set(key, line);
            }
        }
    }
    for (const [id, line] of Object.entries(saved)) {
        if (!line || (line.noteId && !record.observations?.[line.noteId])) continue;
        const note = record.observations?.[line.noteId];
        const area = note ? areaFor(record, line.noteId, note).area : line.location;
        lines.set(id, { ...line, area });
    }
    return lines;
}
