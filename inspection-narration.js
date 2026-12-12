// All offsets are milliseconds on the microphone's clock. Network, photo
// encoding and recognition completion times are unrelated to the shutter.
const token = word => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const burstMs = 8000;

export function recordingSegments(result, clean) {
    // Apply the same speech filter before matching words to cleaned text.
    // Dropped filler tokens must not shift later descriptions to another shot.
    const words = Array.isArray(result.words) ? result.words.flatMap(word => {
        if (!Number.isFinite(word.start) || typeof word.word !== 'string') return [];
        const text = clean(word.word);
        return text ? [{ start: word.start, word: text }] : [];
    }) : [];
    const segments = [];
    let cursor = 0;
    for (const segment of result.segments) {
        if (segment.no_speech_prob > 0.6 && segment.avg_logprob < -1) continue;
        const text = clean(segment.text);
        if (!text) continue;
        // Use only the accepted segment text. A word list can contain rejected
        // speech, and its punctuation and contractions can differ from the text.
        while (cursor < words.length && words[cursor].start < segment.start - .05) cursor++;
        const tokens = text.split(/\s+/);
        const wordTimes = tokens.map((part, index) => {
            const key = token(part);
            for (let i = cursor; key && i < Math.min(cursor + 4, words.length); i++) {
                if (words[i].start > segment.end) break;
                if (token(words[i].word) !== key) continue;
                cursor = i + 1;
                return words[i].start * 1000;
            }
            const duration = segment.end > segment.start ? segment.end - segment.start : 0;
            return (segment.start + duration * index / tokens.length) * 1000;
        });
        segments.push({ text, at: wordTimes[0], wordTimes });
    }
    return segments;
}

// A single speech result can span several subjects, even without punctuation.
// Keep the original wording and use clock offsets only to place each phrase.
const transition = /(?<=[.!?;])\s+|(?<!\band)\s+(?=(?:and\s+)?(?:here['’]s|here (?:is|are)|there['’]s|this is|(?:now|next)(?= (?:I|we|the)\b))\b)/i;

function phrases(segment, describe) {
    let offset = 0;
    const parts = [];
    for (const text of segment.text.split(transition)) {
        const at = segment.wordTimes?.[offset] ?? segment.at;
        offset += text.split(/\s+/).length;
        const cue = describe?.(text);
        // Keep lead-ins such as “now I'm going to take a picture” with the
        // following description instead of assigning them a separate frame.
        const previous = parts.at(-1);
        if (describe && previous && !previous.cue) {
            previous.text += ' ' + text;
            previous.at = at;
            previous.cue = cue;
        } else {
            parts.push({ text, at, cue });
        }
    }
    return parts;
}

export function matchNarration(shots, segments, describe, isTask = () => false) {
    const parts = segments.flatMap(segment => phrases(segment, describe));
    const byShot = new Map();
    if (!shots.length) return byShot;
    // When a recognizer releases several distinct descriptions together, use
    // their order to break timing ties. Never assume the first shot is wide.
    let previousCue;
    const anchors = new Set();
    for (const part of parts) {
        if (part.cue && part.cue !== previousCue) {
            anchors.add(part);
            previousCue = part.cue;
        }
    }
    // A transcript without timestamps can only resolve an unambiguous
    // one-description-per-frame sequence. Otherwise keep it as a room note.
    const timed = parts.every(part => Number.isFinite(part.at));
    if (!timed && (anchors.size !== shots.length || parts.length !== shots.length)) return byShot;
    if (anchors.size < 2 || anchors.size > shots.length) anchors.clear();
    let index = 0;
    let previousAnchor = -1;
    for (const part of parts) {
        const anchor = anchors.delete(part);
        const first = anchor ? Math.max(index, previousAnchor + 1) : index;
        const distance = i => Math.abs(shots[i].at - part.at);
        while (index + 1 < shots.length && distance(index + 1) < distance(index)) index++;
        // Prefer distinct frames for consecutive subjects, but don't move a
        // description across a long pause just to fill a silent frame.
        const last = shots.length - 1 - anchors.size;
        const ordered = Math.min(last, Math.max(first, index));
        if (first <= last && (!timed || distance(ordered) <= burstMs)) index = ordered;
        if (anchor) previousAnchor = index;
        const shot = shots[index];
        if (!byShot.has(shot)) byShot.set(shot, { parts: [], related: [] });
        byShot.get(shot).parts.push(part.text);
    }
    // Link a short run to the same note only when the inspector actually
    // described multiple overviews. Stop at another description or reminder.
    const shared = new Set();
    for (const [i, shot] of shots.entries()) {
        const note = byShot.get(shot);
        if (!note || isTask(shot)) continue;
        const text = note.parts.join(' ');
        if (describe?.(text) !== 'Overview' || !/\b(?:overviews|photos|pictures|shots|views)\b/i.test(text)) continue;
        for (const step of [-1, 1]) {
            for (let j = i + step; shots[j]; j += step) {
                const other = shots[j];
                if (byShot.has(other) || shared.has(other) || isTask(other) ||
                    (other.target?.id ?? other.target) !== (shot.target?.id ?? shot.target) ||
                    Math.abs(other.at - shot.at) > burstMs) break;
                note.related.push(other.batch);
                shared.add(other);
            }
        }
    }
    return byShot;
}
