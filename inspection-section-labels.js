export const elevationSubjects = ['Window', 'Window screen', 'Door', 'Garage door', 'Siding', 'Trim', 'Gutter', 'Downspout', 'Fascia', 'Soffit', 'Soft metal'];

// Read either order without rewriting adjacent words. In "rear elevation,
// front door" the direction belongs to the preceding elevation only once.
const direction = '(front|right|rear|back|left|north|east|south|west)';
const placePattern = new RegExp('\\b(?:' + direction + '[ -]+(elevation|side|(?:roof[ -]+)?slope)' +
    '|(elevation|(?:roof )?slope)[ ,:·-]+' + direction + ')\\b', 'gi');

export function exteriorLocations(text) {
    const locations = new Set();
    for (const match of text.toLowerCase().matchAll(placePattern)) {
        const before = text.slice(0, match.index);
        if (/\b(?:not|rather than)\s+(?:the\s+)?$/i.test(before)) continue;
        const type = match[2] || match[3];
        if (type === 'side') {
            const of = /^\s+of\s+(?:the\s+)?(\w+)/i.exec(text.slice(match.index + match[0].length));
            if (/\b(?:bottom|top|lower|upper)\s+$/i.test(before) ||
                (of && !/^(?:house|property|building|home|structure)$/i.test(of[1]))) continue;
        }
        const side = (match[1] || match[4]).replace('back', 'rear');
        const slope = type.endsWith('slope');
        if (/^(north|east|south|west)$/.test(side)) {
            if (slope) locations.add(side);
        } else {
            locations.add(side + (slope ? '-slope' : ''));
        }
    }
    return locations;
}

// Speech services sometimes spell "eave" as "eve". Accept that spelling
// only with "roof". A drip edge or fascia alone doesn't identify a section.
export function roofEaveName(text) {
    const names = /\b(?:roof[ ,:·–—-]+(?:dash )?(?:eaves?|eves?|edges?)|(?:edges?|eaves?) of (?:the )?roof|eaves?)\b/gi;
    for (const match of text.matchAll(names)) {
        if (!/\b(?:not|rather than)\s+(?:the\s+)?$/i.test(text.slice(0, match.index))) return match[0];
    }
    return '';
}

// Match "window screen" and "garage door" as single components.
const subjects = new Map(elevationSubjects.map(name => [name.toLowerCase(), name]));
const componentPattern = new RegExp('\\b(' + [...subjects.keys()].sort((a, b) => b.length - a.length).join('|') + ')s?\\b', 'g');

function spokenDamage(text) {
    for (const clause of text.split(/[.!;\n]|\b(?:but|however)\b|,\s+(?=(?:the )?(?:front |rear )?(?:door|window)\b)/)) {
        // A question or a request to check something is not a finding.
        if (/\?|\b(?:no|not|never|without|none|denies|free of|ruled? out)\b|n['’]t\b/.test(clause)) continue;
        if (/\b(?:possible|possibly|maybe|might|could|if|whether|(?:check|look)(?:ing)? for)\b/.test(clause)) continue;
        const mechanical = /\bmechanical (damage|dents?|denting)\b/.exec(clause);
        const glazing = /\bglazing[ -]beads? (?:damage|(?:is |are )?damaged|has damage)\b/.test(clause) ||
            /\b(?:damaged|damage (?:to|on)(?: the)?) glazing[ -]beads?\b/.test(clause);
        if (!mechanical && !glazing) continue;
        const detail = mechanical ? 'Mechanical ' + mechanical[1] : 'Glazing bead damage';
        const corner = /\b(?:(?:lower|bottom|upper|top|right|left|hand)[ -]+){1,3}(?:corner|edge|side)\b/.exec(clause);
        return corner ? detail + ' at ' + corner[0].replaceAll('-', ' ') : detail;
    }
    return '';
}

// Use only speech associated with this shutter press. Measurements still
// require visual evidence, even when a tape measure is mentioned.
export function elevationObservation(transcript) {
    const text = transcript.toLowerCase().replace(/[ \t]+/g, ' ');
    const framing = text.match(/\b(?:overview|wide shot|overall view|close[ -]?up)\b/g)?.at(-1);
    if (framing && !framing.startsWith('close')) return { label: 'Overview' };
    const components = new Set([...text.matchAll(componentPattern)].map(match => subjects.get(match[1])));
    // Let the image check identify the subject if the note lists several.
    const subject = components.size === 1 ? [...components][0] : '';
    const finding = subject ? spokenDamage(text) : '';
    const label = [subject, finding, framing ? 'Close-up' : ''].filter(Boolean).join(' · ');
    return { subject, finding, label };
}
