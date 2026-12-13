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

// Speech services can end a segment in the middle of a description. Finish
// short connected phrases within this take before matching them to shutters.
// Do this before noise filtering so "not" + "leaking" stays negative.
export function settledNarration(segments, { cleanDictation, speechContinues }) {
    const joined = [];
    for (const segment of segments) {
        const previous = joined.at(-1);
        const gap = segment.at - previous?.wordTimes.at(-1);
        const wordTimes = segment.wordTimes || segment.text.split(/\s+/).map(() => segment.at);
        if (previous && (!Number.isFinite(gap) || gap <= 2500) && speechContinues(previous.text, segment.text)) {
            previous.text += ' ' + segment.text;
            previous.wordTimes.push(...wordTimes);
        } else {
            joined.push({ ...segment, wordTimes: [...wordTimes] });
        }
    }
    return joined.flatMap(segment => {
        const text = cleanDictation(segment.text);
        if (!text) return [];
        if (text === segment.text) return [segment];
        // Discard timestamps belonging to rejected fragments as well.
        const words = segment.text.split(/\s+/);
        let offset = 0;
        const wordTimes = text.split(/\s+/).map(word => {
            const index = words.indexOf(word, offset);
            if (index < 0) return segment.at;
            offset = index + 1;
            return segment.wordTimes[index];
        });
        return [{ text, at: wordTimes[0], wordTimes }];
    });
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
    // With no speech clock, a single overview can still describe one
    // uninterrupted burst. Never guess which burst or detail it belongs to.
    const timed = parts.every(part => Number.isFinite(part.at));
    const sameRun = (a, b) => (a.target?.id ?? a.target) === (b.target?.id ?? b.target) &&
        Math.abs(a.at - b.at) <= burstMs;
    // A room observation spoken well away from any shutter is still saved
    // by the caller, but isn't evidence of what the nearest photo shows.
    if (describe && timed && parts.length === 1 &&
        !shots.some(shot => Math.abs(shot.at - parts[0].at) <= burstMs)) return byShot;
    if (!timed && (anchors.size !== shots.length || parts.length !== shots.length)) {
        if (parts.length !== 1 || parts[0].cue !== 'Overview' ||
            shots.some((shot, i) => isTask(shot) || (i && !sameRun(shot, shots[i - 1])))) return byShot;
    }
    if (anchors.size < 2 || anchors.size > shots.length) anchors.clear();
    let index = 0;
    let previousAnchor = -1;
    for (const part of parts) {
        const anchor = anchors.delete(part);
        const first = anchor ? Math.max(index, previousAnchor + 1) : index;
        // A live result queued during capture can only arrive once the
        // shutter handler returns. Count that interval as part of this shot.
        const distance = i => {
            const elapsed = part.at - shots[i].at;
            return elapsed < 0 ? -elapsed : Math.max(0, elapsed - (shots[i].captureMs || 0));
        };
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
    // “Here's my bathroom overview” applies to the same run of shutters
    // as “overview photos”. Only overviews can extend to silent frames.
    const shared = new Set();
    for (const [i, shot] of shots.entries()) {
        const note = byShot.get(shot);
        if (!note || isTask(shot)) continue;
        const text = note.parts.join(' ');
        if (describe?.(text) !== 'Overview') continue;
        for (const step of [-1, 1]) {
            for (let j = i + step; shots[j]; j += step) {
                const other = shots[j];
                if (shared.has(other) || isTask(other) ||
                    !sameRun(other, shots[j - step])) break;
                const next = byShot.get(other);
                if (next) {
                    // A comment about the background continues the same view.
                    // Keep its words once, in order, without inventing a detail.
                    const words = next.parts.join(' ');
                    if (step < 0 || describe(words) ||
                        !/\b(?:background|at the edge|behind me|in the distance|can see|visible|no damage)\b/i.test(words)) break;
                    note.parts.push(...next.parts);
                    byShot.delete(other);
                }
                note.related.push(other.batch);
                shared.add(other);
            }
        }
    }
    return byShot;
}
