const INSPECTION_STORE_KEY = 'apex_inspection_record_v1';
const pendingInspectionSaves = new Set();
// A placeholder can be displayed, but must never be saved or backed up as real work.
// Keep the exact raw text when available. A failed storage read has no snapshot.
const unreadableRecords = new WeakMap();
const UNREADABLE_MESSAGE = 'The saved inspection could not be read, so this change was not saved. Your stored data has been left untouched.';
const ASSET_TIMEOUT_MS = 10000;
// Keep the original capture ID so existing eave photos and their notes stay linked.
const roofEave = Object.freeze({ id: 'roof-eaves', label: 'Roof - Eave', section: 'Roof edge' });
let inspectionDatabase;

function inspectionId() { return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`; }

function inspectionOriginals() {
    if (inspectionDatabase) return inspectionDatabase;
    const opening = new Promise((resolve, reject) => {
        const request = indexedDB.open('apex_inspection_originals', 1);
        const timer = setTimeout(() => reject(new Error('Device storage did not open in time.')), ASSET_TIMEOUT_MS);
        request.onupgradeneeded = () => request.result.createObjectStore('photos');
        request.onsuccess = () => {
            clearTimeout(timer);
            const db = request.result;
            // An open request can't be canceled. Ignore it if a retry already took its place.
            if (inspectionDatabase !== opening) return db.close();
            db.onclose = db.onversionchange = () => {
                if (inspectionDatabase === opening) inspectionDatabase = null;
                db.close();
            };
            resolve(db);
        };
        request.onerror = () => {
            clearTimeout(timer);
            reject(request.error);
        };
    });
    inspectionDatabase = opening;
    opening.catch(() => { if (inspectionDatabase === opening) inspectionDatabase = null; });
    return opening;
}

async function originalTransaction(key, value) {
    const opening = inspectionOriginals();
    const db = await opening;
    return new Promise((resolve, reject) => {
        const transaction = db.transaction('photos', value === undefined ? 'readonly' : 'readwrite');
        const store = transaction.objectStore('photos');
        const request = value === undefined ? store.get(key) : store.put(value, key);
        const timer = setTimeout(() => {
            reject(new Error('Device storage did not respond in time.'));
            try { transaction.abort(); } catch { /* Already committing or closed. */ }
            if (inspectionDatabase === opening) {
                inspectionDatabase = null;
                db.close();
            }
        }, ASSET_TIMEOUT_MS);
        transaction.oncomplete = () => {
            clearTimeout(timer);
            resolve(request.result);
        };
        transaction.onerror = transaction.onabort = () => {
            clearTimeout(timer);
            reject(transaction.error || new Error('Device storage interrupted.'));
        };
    });
}

function damageCaptureLabel(stageTitle, description) {
    if (/\bdoor\b/i.test(description) && /\bmechanical (?:damage|dents?|denting)\b/i.test(description)) {
        return `${stageTitle} · Door · Mechanical damage`;
    }
    return `${stageTitle} · ${description[0].toUpperCase()}${description.slice(1)} · Close-up`;
}

function normalizeGuidedPhotoLabel(label) {
    return label.replace(/^Roof overview(?:\s+overview)+\b/i, 'Roof overview');
}

const captureRoomType = /\b(bedroom|bath\s?room|kitchen|laundry room|living room|hallway|dining room|family room|office|garage|basement|utility room|attic|foyer)\b/i;

function captureRoomLabel(name) {
    const match = captureRoomType.exec(name);
    if (!match) return name;
    const before = name.slice(0, match.index).trim();
    const after = name.slice(match.index + match[0].length).replace(/^\s*(?:·|[-–—]\s+)?\s*/, '');
    if (before && after) return name;
    const type = match[0].replace(/bath room/i, 'bathroom').toLowerCase();
    let identifier = before || after;
    identifier = identifier.replace(/^(?:the|a)\s+/i, '').replace(/['’]s$/i, '')
        .replace(/^(daughter|son|child|kid)s$/i, '$1').replace(/^master$/i, 'Primary');
    const initialCap = value => value.charAt(0).toUpperCase() + value.slice(1);
    return [initialCap(type), initialCap(identifier)].filter(Boolean).join(' · ');
}

function normalizeBathroomPhotoLabel(label, note = '', photo) {
    const cabinet = /^((?:[\w-]+ )*bathroom · (?:[^·]+ · )?)Cabinet(?:ry)?\b/i;
    const separateStorage = /\b(?:(?:linen|medicine|storage|wall(?:-mounted)?|separate|standalone|freestanding) (?:cabinet|cupboard)|(?:cabinet|cupboard) (?:over|above) the toilet|(?:cabinet|cupboard) without a sink)\b/i;
    // Repair old automatic hardware captions offline as well as in reports.
    // The old image check guessed a compartment from cropped drawer slides.
    const hardware = /^((?:[\w-]+ )*bathroom · (?:[^·]+ · )?)(?:Vanity|Cabinet|Storage cabinet)(?: · Under sink)? · (Drawer construction|Hinge)$/i.exec(label);
    if (hardware) {
        const separate = photo.fieldCaptureCabinet === 'Separate cabinet' || separateStorage.test(note) ||
            (hardware[2] === 'Hinge' && !photo.fieldCaptureTask && / · Storage cabinet · Hinge$/.test(label));
        return hardware[1] + (separate ? 'Storage cabinet' : 'Vanity') + ' · ' + hardware[2];
    }
    if (!cabinet.test(label)) return label;
    const underSink = / · Under sink(?: · |$)/i.test(label);
    return underSink || !separateStorage.test(label + ' ' + note) ? label.replace(cabinet, '$1Vanity') : label;
}

// Older checks treated a difference from the expected subject as a defect.
// Remove just that flag when reading saved inspections, including offline.
function normalizePhotoIssue(issue) {
    return issue === 'Photo may show a different subject' ? '' : issue;
}

function normalizeWaterTrimLabel(label, photo, notes, namedRoom) {
    const match = / · (Baseboard|Door casing)(?: · Tape measure| measurement)(?= · |$)/i.exec(label);
    if (!match || (!namedRoom && !photo.fieldCaptureShot?.startsWith('water-'))) return label;
    const kind = match[1].toLowerCase() === 'baseboard' ? 'baseboard' : 'casing';
    const check = notes?.['fieldPhotoReview:' + photo.revision];
    const confirmed = notes?.['waterEvidenceConfirmed:' + photo.revision];
    if ((check?.subjectId === photo.fieldCaptureShot && !photo.qualityWarning && !check.failed &&
        !check.issue && check.waterVerifiedTrim?.includes(kind)) ||
        (confirmed?.room === photo.fieldCaptureShot && confirmed.keys?.includes(kind))) {
        return label.replace(match[0], ' · ' + match[1] + ' measurement');
    }
    return label.replace(match[0], ' · ' + match[1]);
}

// An English speech request can still produce stray syllables in other
// scripts. Keep accented Latin names, punctuation and measurement symbols.
const straySpeech = /(?:(?![\p{Script=Latin}µμΩ])\p{L}\p{M}*|[\u3000-\u303f\u3040-\u30ff\uff01\uff0c\uff0e\uff1a\uff1b\uff1f\uff61-\uff65])+/gu;

function englishSpeech(text) {
    if (!/[^\x00-\x7f]/.test(text)) return text;
    // Some clipped syllables are returned as a standalone Latin-script
    // utterance with a phonetic spelling. Check the detached fragment only,
    // not names in a sentence, ordinary accents, dimensions or typed notes.
    const words = text.replace(straySpeech, ' ').replace(
        /(?<!\S)((?:\p{Script=Latin}\p{M}*){1,4})([.!?…]*)(?=\s|$)/gu,
        (fragment, word, punctuation, offset, source) => {
            if (!/[\u0250-\u02af\u0304\u0306\u030c\u0328]/u.test(word.normalize('NFD'))) return fragment;
            // A question mark can be attached to the tail of an interim result.
            const detached = /(?:^|[.!?;\n])[ \t]*$/.test(source.slice(0, offset)) &&
                (punctuation || /^[ \t]*(?:\n|$)/.test(source.slice(offset + fragment.length)));
            return detached || punctuation.includes('?') ? ' ' : fragment;
        });
    if (words === text) return text;
    // A removed fragment can separate two words or occupy its own line.
    return words.replace(/(^|[.!?,;:])[ \t]+[,.!?;:]+(?=\s|$)/gm, '$1')
        .replace(/[ \t]+([.,;:!?])(?=\s|$)/g, '$1')
        .replace(/[ \t]+/g, ' ').replace(/^ +| +$/gm, '')
        .replace(/\n{2,}/g, '\n').trim();
}

function cleanFieldTranscript(text) {
    if (typeof text !== 'string') return '';
    const cleaned = englishSpeech(text)
        .replace(/(^|[.!?]\s+|\n)\s*(?:(?:please )?subscribe to (?:my|the|our|this) channel|(?:thanks|thank you) for watching)(?:[.!?]+|$)/gi, '$1')
        .trim();
    return /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : '';
}

// Apply this only to complete speech fragments. The recognizer also supplies
// individual words for timing, including essential words such as "not".
function strayDictation(text) {
    const phrase = text.trim().replace(/[.!?,;…]+$/, '').trim();
    if (!phrase) return true;
    // Keep readings, abbreviations, names and short findings such as Dry or Wet.
    if (!/^[a-z ,]+$/i.test(phrase) || /\b[A-Z]{2,}\b|\s[A-Z]$/.test(phrase)) return false;
    const words = phrase.toLowerCase().split(/[, ]+/);
    const filler = /^(?:u+h+|u+m+|a+h+|h+m+|m+h*m+|er+|okay|ok|yeah|now|so|a|an|the|and|then|not)$/;
    if (words.every(word => filler.test(word))) return true;
    if (words.length > 1 && words.every(word => /^(?:got|blah)$/.test(word))) return true;
    // Isolated clipped syllables can arrive separately or in a single burst
    // at the end of a recording. Never remove a word from a useful sentence.
    const clipped = /^(?:[a-z]{1,3}(?:sd|td|kd|tg|gd)|[bcdfghjklmnpqrstvwxz]{4,})$/;
    const pieces = words.filter(word => !filler.test(word));
    for (let i = 0; i < pieces.length; i++) {
        if (clipped.test(pieces[i])) continue;
        if (/^[a-z]{2,3}$/.test(pieces[i]) && !/^(?:dry|wet|bed|fan|pex|tub|ac|no)$/.test(pieces[i]) &&
            /^[bcdfghjklmpqrtvwxz]$/.test(pieces[i + 1])) {
            i++;
            continue;
        }
        return false;
    }
    return true;
}

function speechContinues(before, after) {
    if (!before || typeof after !== 'string' || !after || /[.!?;]$/.test(before) ||
        /^(?:here['’]s|here (?:is|are)|this is|these are|now I|next I)\b/i.test(after)) return false;
    if (strayDictation(before) && !/^(?:not|an?|the)$/i.test(before)) return false;
    if (strayDictation(after) && !/^not$/i.test(after)) return false;
    if (/\b(?:the|an?|under|underneath|of|is|are|was|were|has|have|no|not|without|doesn['’]t|isn['’]t)$/i.test(before)) return true;
    if (/\bwater$/i.test(before) && /^(?:supply|line|loss|damage|leak|meter)\b/i.test(after)) return true;
    if (/\bsupply$/i.test(before) && /^(?:lines?|hoses?)\b/i.test(after)) return true;
    return /\b(?:reads?|measures?|reading|measurement)$/i.test(before) && /^\d/.test(after);
}

function cleanDictation(text, following = '') {
    const cleaned = cleanFieldTranscript(text);
    const phrases = cleaned.split(/(?<=[.!?;])\s+|[\r\n]+/);
    const accepted = phrases.filter((part, i) => !strayDictation(part) ||
        speechContinues(part, phrases[i + 1] || following));
    const result = accepted.length === phrases.length ? cleaned : accepted.join(' ').trim();
    // Some recognizers flatten all segments into one unpunctuated line.
    // Trim a trailing stammer and adjacent noise, stopping at real words.
    if (!/\b([a-z])(?:[ ,]+\1){2,}[.!?]*$/i.test(result)) return result;
    const words = result.split(/\s+/);
    let end = words.length;
    for (let i = words.length - 3; i >= Math.max(0, words.length - 12); i--) {
        if (strayDictation(words.slice(i).join(' '))) end = i;
    }
    return words.slice(0, end).join(' ');
}

function cleanSavedSpeech(note, following) {
    if (note?.audioPreview) note.audioPreview = cleanDictation(note.audioPreview);
    if (!note?.dictated || typeof note.details !== 'string') return;
    const captured = note.fieldCaptureShot || note.id === 'field-capture-opening';
    const next = following?.dictated && following.fieldCaptureShot === note.fieldCaptureShot ? following.details : '';
    const details = captured ? cleanDictation(note.details, next) : englishSpeech(note.details);
    if (details === note.details) return;
    // Retain the original on this device. Only cleaned text goes into the
    // field, photo context and report.
    note.originalDictation ??= note.details;
    note.details = cleanFieldTranscript(details);
    if (!note.details && note.audioKey && note.audioPending) {
        note.audioPending = false;
        note.audioNeedsReview = true;
    }
}

function emptyInspection() {
    return { startedAt: new Date().toISOString(), photos: {}, absences: {}, notes: {}, observations: {}, sectionStates: {} };
}

function hasInspectionWork(record) {
    return [record.photos, record.observations, record.absences, record.notes, record.property, record.deletedItems, record.sectionStates]
        .some(value => Object.keys(value || {}).length);
}

function readInspectionRecord() {
    let stored;
    try {
        stored = localStorage.getItem(INSPECTION_STORE_KEY);
        // Only a missing key indicates a first visit. Even valid JSON can be a damaged record.
        const record = stored === null ? emptyInspection() : JSON.parse(stored);
        const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
        if (!isMap(record) || !isMap(record.photos) || !isMap(record.notes)) throw new Error('Invalid inspection data.');
        for (const key of ['observations', 'absences', 'sectionStates']) {
            if (record[key] === undefined) record[key] = {};
            if (!isMap(record[key])) throw new Error('Invalid inspection entries.');
        }
        // Rename presentation metadata, not IDs or IndexedDB keys referenced by notes.
        const renameSection = value => {
            if (!value || typeof value !== 'object') return;
            if (value.section === 'Ridge') value.section = 'Shingles';
            Object.values(value).forEach(child => { if (child && typeof child === 'object') renameSection(child); });
        };
        renameSection(record);
        if (record.sectionStates.Ridge && !record.sectionStates.Shingles) record.sectionStates.Shingles = record.sectionStates.Ridge;
        delete record.sectionStates.Ridge;
        const namedSections = record.notes?.fieldCapture?.namedSections || [];
        for (const section of namedSections) section.label = captureRoomLabel(section.label);
        const namedWaterRooms = new Set(namedSections.filter(section => section.waterRoom).map(section => section.id));
        cleanSavedSpeech(record.notes?.fieldDraft);
        const observations = Object.values(record.observations);
        for (const [index, note] of observations.entries()) {
            cleanSavedSpeech(note, observations[index + 1]);
            if (note.fieldCaptureShot === roofEave.id) {
                note.section = roofEave.section;
                note.location = roofEave.label;
            }
            if (typeof note.location === 'string' && (namedWaterRooms.has(note.fieldCaptureShot) || note.fieldCaptureShot?.startsWith('water-'))) {
                note.location = captureRoomLabel(note.location);
            }
        }
        for(const photo of Object.values(record.photos || {})) {
            const check = record.notes?.['fieldPhotoReview:' + photo.revision];
            if (check?.issue) check.issue = normalizePhotoIssue(check.issue);
            if (photo.qualityWarning) photo.qualityWarning = normalizePhotoIssue(photo.qualityWarning);
            if (photo.fieldCaptureShot === roofEave.id) {
                photo.section = roofEave.section;
                photo.label = roofEave.label;
                if (photo.guidedLabelEdited && photo.guidedLabel) {
                    photo.guidedLabel = photo.guidedLabel.replace(/^(?:Roof · )?Eaves?(?= · |$)/i, roofEave.label);
                } else delete photo.guidedLabel;
                continue;
            }
            const namedRoom = namedWaterRooms.has(photo.fieldCaptureShot);
            if (namedRoom || photo.fieldCaptureShot?.startsWith('water-')) {
                for (const key of ['label', 'guidedLabel']) {
                    if (typeof photo[key] !== 'string') continue;
                    const [room, ...details] = photo[key].split(' · ');
                    // Existing hierarchical labels already have a separate room identifier.
                    photo[key] = [captureRoomLabel(room), ...details].join(' · ');
                }
            }
            if (!photo.guidedLabelEdited) {
                const note = record.observations[photo.fieldCaptureNoteId]?.details ?? '';
                for (const key of ['label', 'guidedLabel']) {
                    if (typeof photo[key] === 'string') {
                        photo[key] = normalizeWaterTrimLabel(normalizeBathroomPhotoLabel(photo[key], note, photo), photo, record.notes, namedRoom);
                    }
                }
            }
            if (typeof photo.guidedLabel === 'string') photo.guidedLabel = normalizeGuidedPhotoLabel(photo.guidedLabel);
            const captureStage = /^(.*?) · Photo \d+$/.exec(photo.label || '')?.[1];
            if (captureStage && typeof photo.damageTarget === 'string' && photo.damageTarget.trim() && !photo.guidedLabelEdited) {
                photo.guidedLabel = damageCaptureLabel(captureStage, photo.damageTarget.trim());
            }
            if(photo.hailSlopeId && photo.hailStep) {
                const slope=record.notes?.hailSlopes?.find(s=>s.id===photo.hailSlopeId);
                if(slope)photo.label=`${slope.name} · ${photo.hailStep}`;
            }
        }
        // Presentation labels for detail photos come from saved inspection words,
        // never filenames. Keep stable IDs/original keys and sourceName intact.
        const linked = new Map();
        Object.values(record.observations).sort((a,b)=>String(a.updatedAt||'').localeCompare(String(b.updatedAt||''))).forEach(note=>{
            linked.set(note.photoId,note);
            for (const ids of Object.values(note.brittleTest?.photos || {})) if(Array.isArray(ids)) ids.forEach(id=>linked.set(id,note));
        });
        for (const [id, photo] of Object.entries(record.photos || {})) {
            if (!id.startsWith('observation-photo:')) continue;
            const note=linked.get(id);
            const generated=note?.photoTitle;
            const title=generated?.photoId===id && generated?.transcript===note.details && typeof generated.value==='string' ? generated.value.trim().slice(0,100) : String(note?.details || '').trim().replace(/\s+/g,' ').slice(0,100);
            const prefix=photo.elevationKey ? `${photo.elevationKey.charAt(0).toUpperCase()+photo.elevationKey.slice(1)} Elevation` : '';
            const chimneyPrefix = photo.parentPhotoId && record.photos[photo.parentPhotoId]?.component === 'Chimney' ? 'Chimney measurement' : '';
            const testPrefix = ['before','during','after'].includes(photo.brittlePhase) ? `Brittle test · ${photo.brittlePhase === 'before' ? 'Before test' : photo.brittlePhase === 'during' ? 'During lift' : 'After test'}` : '';
            photo.label=[prefix,chimneyPrefix,testPrefix,title || (testPrefix ? '' : 'Detail photo')].filter(Boolean).join(' · ');
        }
        // Never update legacy metadata until the entire saved record has been read.
        if (!record.id) {
            record.id = inspectionId();
            try { localStorage.setItem(INSPECTION_STORE_KEY, JSON.stringify(record)); }
            catch { /* A full device can still display a valid record. The next write reports the error. */ }
        }
        return record;
    } catch {
        const blank = { ...emptyInspection(), id: inspectionId() };
        unreadableRecords.set(blank, stored);
        return blank;
    }
}

// Read the location from the individual shot before comparing it to its
// neighbors. A supply line alone could also belong to a toilet or appliance.
function supplyLineShot(photo, record) {
    const section = photo.fieldCaptureShot;
    if (!section || section === 'auto' || photo.guidedLabelEdited || photo.fieldLocationEdited ||
        photo.fieldCaptureRetakeOf || (photo.fieldCaptureTask && photo.fieldCaptureTask !== 'water-supply-line')) return;
    const match = /^(.*?) · (?:(Vanity|Cabinet) · Under sink · )?Supply line$/i.exec(photo.guidedLabel || photo.label);
    if (!match) return;
    const review = record.notes?.['fieldPhotoReview:' + photo.revision];
    const check = review?.subjectId === section ? review : undefined;
    if (photo.qualityWarning || check?.failed || check?.issue || check?.waterArea === 'Separate cabinet' ||
        (check?.waterSubject && check.waterSubject !== 'Supply line')) return;
    const note = record.observations[photo.fieldCaptureNoteId];
    const words = note?.details || check?.context || '';
    if (photo.fieldCaptureCabinet === 'Separate cabinet' ||
        /\b(?:toilet|bidet|tub|shower|dishwasher|washer|refrigerator|fridge|ice maker|water heater|separate cabinet|not (?:under|in|inside))\b/i.test(words)) return;
    const room = match[1];
    const cabinet = /\bbathroom\b/i.test(room) ? 'Vanity' : 'Cabinet';
    const location = [room, cabinet, 'Under sink'].join(' · ');
    const full = location + ' · Supply line';
    // The original narration caption can be more precise than a later
    // visual label. A reminder shot may only have the linked words.
    const underSink = !!match[2] || photo.label === full || photo.label === location ||
        check?.waterArea === 'Under-sink cabinet' ||
        /\b(?:under(?:neath)?|beneath|below)[ -](?:(?:the|this|hall|primary|master|guest|upstairs|downstairs|bathroom|kitchen) )*(?:sink|vanity)\b/i.test(words);
    return { photo, section, group: photo.fieldWaterCaptureGroup, at: Date.parse(photo.capturedAt), full, underSink };
}

// An image review may already have finished when its spoken note arrives.
// Repair the display copy too, including older inspections opened offline.
function applyRoomCaption(photo, record, rooms) {
    const section = photo.fieldCaptureShot;
    if (!section || photo.guidedLabelEdited || photo.fieldLocationEdited ||
        (!/^(?:room|water)-/.test(section) && !rooms.has(section))) return;
    const check = record.notes?.['fieldPhotoReview:' + photo.revision];
    const linked = record.observations[photo.fieldCaptureNoteId];
    const sameRoom = linked && linked.fieldCaptureShot === section;
    const narrated = sameRoom && (linked.dictated || photo.fieldCaptureNarrated);
    if (photo.fieldCaptureTask || (check?.subjectId === section && check.waterVerifiedTrim?.length)) return;
    if (narrated && / · (?:Overview|Baseboard|Door casing)$/i.test(photo.label)) {
        photo.guidedLabel = photo.label;
        return;
    }
    if (narrated && photo.label === linked.location && /\bover[ -]?views?\b/i.test(linked.details)) {
        photo.guidedLabel = photo.label + ' · Overview';
        return;
    }
    // An older automatic trim guess is not a direction from the inspector.
    // Preserve room identifiers (for instance Bedroom · Daughter).
    const guess = /^(.*) · (Baseboard|Door casing)$/i.exec(photo.guidedLabel || photo.label);
    if (!guess || (!photo.guidedLabel && check?.subjectId !== section)) return;
    const words = sameRoom ? linked.details : check?.subjectId === section ? check.context : '';
    const named = guess[2] === 'Baseboard' ? /\bbase[ -]?boards?\b/i : /\b(?:casings?|door trim|trim around the door)\b/i;
    if (!named.test(words)) {
        photo.guidedLabel = check?.subjectId === section && check.waterEvidence?.includes('overview')
            ? guess[1] + ' · Overview' : guess[1];
    }
}

function readCaptionedRecord() {
    const record = readInspectionRecord();
    // The shutter can come just before or after the spoken description.
    // Project captions only on the display copy. A later check, edit or
    // deletion can change the result, and an inherited label can never
    // become an independent source on the next save or backup.
    const rooms = new Set(record.notes?.fieldCapture?.namedSections?.filter(item => item.room || item.waterRoom).map(item => item.id));
    const shots = Object.values(record.photos).map(photo => {
        applyRoomCaption(photo, record, rooms);
        return supplyLineShot(photo, record);
    });
    if (!shots.some(shot => shot?.underSink)) return record;
    function fillLocations(ordered) {
        let source;
        for (const shot of ordered) {
            if (shot?.underSink) shot.photo.guidedLabel = shot.full;
            // File imports have a save time, but no live camera session.
            if (!shot?.group || !Number.isFinite(shot.at)) {
                source = undefined;
                continue;
            }
            if (shot.underSink) source = shot;
            else if (source && shot.section === source.section && shot.group === source.group &&
                shot.full === source.full && Math.abs(shot.at - source.at) <= 8000) {
                shot.photo.guidedLabel = source.full;
            } else source = undefined;
        }
    }
    fillLocations(shots);
    fillLocations(shots.reverse());
    return record;
}

function requireReadable(record) {
    if (unreadableRecords.has(record)) {
        window.dispatchEvent(new CustomEvent('inspection-save-error', { detail: UNREADABLE_MESSAGE }));
        throw new Error(UNREADABLE_MESSAGE);
    }
    return record;
}

function writeInspectionRecord(record) {
    requireReadable(record);
    record.updatedAt = new Date().toISOString();
    try { localStorage.setItem(INSPECTION_STORE_KEY, JSON.stringify(record)); }
    catch (error) {
        window.dispatchEvent(new CustomEvent('inspection-save-error', { detail: 'Device storage is unavailable or full. This change was not saved. Export your record before leaving.' }));
        throw error;
    }
    window.dispatchEvent(new CustomEvent('inspection-record-changed'));
}

function thumbnailFrom(source) {
    const canvas = document.createElement('canvas');
    try {
        const scale = Math.min(1, 360 / Math.max(source.width, source.height));
        canvas.width = Math.max(1, Math.round(source.width * scale));
        canvas.height = Math.max(1, Math.round(source.height * scale));
        canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
        const url = canvas.toDataURL('image/jpeg', 0.62);
        return url.startsWith('data:image/') ? url : '';
    } catch {
        // iOS can run out of canvas memory. A missing preview must not cost the original.
        return '';
    } finally {
        canvas.width = canvas.height = 0;
    }
}

function makeThumbnail(dataUrl) {
    return new Promise(resolve => {
        const image = new Image();
        const finish = thumbnail => {
            clearTimeout(timer);
            image.onload = image.onerror = null;
            resolve(thumbnail);
        };
        const timer = setTimeout(() => finish(''), 5000);
        image.onload = () => finish(thumbnailFrom(image));
        image.onerror = () => finish('');
        image.src = dataUrl;
    });
}

window.InspectionStore = {
    startNew() {
        requireReadable(readInspectionRecord());
        writeInspectionRecord({ ...emptyInspection(), id: inspectionId() });
    },
    // Replace the active inspection only after the recovery transaction commits.
    async replaceInspection() {
        if (pendingInspectionSaves.size) throw new Error('Wait for saving to finish.');
        const current = readInspectionRecord();
        const fresh = { ...emptyInspection(), id: inspectionId() };
        if (unreadableRecords.has(current)) {
            const raw = unreadableRecords.get(current);
            if (typeof raw !== 'string') throw new Error(UNREADABLE_MESSAGE);
            await originalTransaction(`recovery:unreadable:${fresh.id}`, raw);
            if (pendingInspectionSaves.size || localStorage.getItem(INSPECTION_STORE_KEY) !== raw) {
                throw new Error('The saved inspection changed. Try again.');
            }
        } else if (hasInspectionWork(current)) {
            return this.activateRestoredRecord(fresh, [], JSON.stringify(current));
        } else if (current.restoreRecoveryKey) {
            // Starting over while still empty must keep the link to earlier work.
            fresh.restoreRecoveryKey = current.restoreRecoveryKey;
        }
        writeInspectionRecord(fresh);
    },
    isUnreadable: (record = readInspectionRecord()) => unreadableRecords.has(record),
    hasWork: hasInspectionWork,
    get: readCaptionedRecord,
    getForBackup: () => requireReadable(readInspectionRecord()),
    roofEave,
    normalizePhotoIssue,
    // A retake has a new revision. AI and device blur checks use different
    // wording for the same problem, so one decision covers both.
    warningKey(id, photo, issue) {
        const kind = /\bblurry\b/i.test(issue) ? 'blur' : issue;
        return 'ignoredPhotoWarning:' + JSON.stringify([photo.revision || id, kind]);
    },
    cleanFieldTranscript,
    cleanDictation,
    speechContinues,
    getForReport() {
        // Omit unconfirmed speech and original, unfiltered text from the report copy.
        const record = readCaptionedRecord();
        delete record.notes.fieldDraft;
        for (const [id, note] of Object.entries(record.observations)) {
            if (!note.details && (note.audioPending || note.audioNeedsReview || note.originalDictation)) {
                delete record.observations[id];
                continue;
            }
            delete note.originalDictation;
            delete note.audioPreview;
        }
        return record;
    },
    hailSteps() {
        const record=readInspectionRecord(),steps=['Test Square Full View','Hail Hit Closeup 1','Hail Hit Closeup 2','Hail Hit Closeup 3'];
        return (record.notes?.hailSlopes || []).flatMap(s=>steps.map((step,index)=>({label:`${s.name} · ${step}`,url:`hail-test-square.html?slope=${encodeURIComponent(s.id)}&item=${index}`})));
    },
    assignLegacyHailSlope(id) {
        const record=readInspectionRecord(),slope=record.notes.hailSlopes?.find(s=>s.id===id);
        if(!slope)throw new Error('Choose an existing slope.');
        if(Object.values(record.photos).some(p=>p.hailSlopeId===id))throw new Error('That slope already has photos. Choose an empty slope.');
        for(const photo of Object.values(record.photos))if(photo.section==='Hail documentation'&&!photo.hailSlopeId){photo.hailStep=photo.hailStep||photo.label;photo.hailSlopeId=id;}
        writeInspectionRecord(record);
    },
    readStoredAsset: key => originalTransaction(key),
    async activateRestoredRecord(record, assets, expected) {
        if (pendingInspectionSaves.size || JSON.stringify(readInspectionRecord()) !== expected) throw new Error('The inspection changed during restore. Try again after saving finishes.');
        // Archive the same snapshot we just verified, even if another tab edits the record.
        const recoveryKey = `recovery:${inspectionId()}`;
        if (!assets.length) {
            await originalTransaction(recoveryKey, expected);
        } else {
            const db = await inspectionOriginals();
            await new Promise((resolve, reject) => {
                const tx = db.transaction('photos', 'readwrite'), store = tx.objectStore('photos');
                store.put(expected, recoveryKey);
                for (const [key, value] of assets) store.put(value, key);
                tx.oncomplete = resolve;
                tx.onerror = tx.onabort = () => reject(tx.error || new Error('Restore storage failed.'));
            });
        }
        if (pendingInspectionSaves.size || JSON.stringify(readInspectionRecord()) !== expected) throw new Error('The inspection changed during restore. Your current inspection was kept.');
        record.restoreRecoveryKey=recoveryKey;
        writeInspectionRecord(record);
        window.dispatchEvent(new Event('inspection-restored'));
    },
    async undoRestore() {
        const current=readInspectionRecord();
        if(!current.restoreRecoveryKey) throw new Error('No previous inspection is available.');
        const previous=JSON.parse(await originalTransaction(current.restoreRecoveryKey));
        if(!previous?.id) throw new Error('Previous inspection could not be read.');
        await this.activateRestoredRecord(previous,[],JSON.stringify(current));
    },
    groupChimneyPhoto(id) {
        const record = readInspectionRecord();
        if (!record.photos[id]) return false;
        record.photos[id].section = 'Accessories';
        record.photos[id].component = 'Chimney';
        record.photos[id].accessoryType = {icon:'🏠',name:'Chimney',description:'Chimney or flue'};
        for (const note of Object.values(record.observations)) {
            if (note.photoId === id) note.section = 'Accessories';
        }
        writeInspectionRecord(record);
        return true;
    },
    recordPhoto(section, label, dataUrl, details = {}, canvas) {
        const record = readInspectionRecord();
        const id = details.id || (section === 'Shingles' && record.photos[`Ridge:${label}`] ? `Ridge:${label}` : `${section}:${label}`);
        const newFieldPhoto = details.fieldCaptureShot && !record.photos[id];
        const revision = inspectionId();
        record.photos[id] = {
            ...details, section, label, capturedAt: new Date().toISOString(), revision,
            originalKey: `${record.id}:${id}:${revision}`, storageStatus: 'saving'
        };
        delete record.absences[id];
        // Older gutter records used a different capitalization.
        if (section === 'Roof edge' && label === 'Gutter Measurement') delete record.absences['Roof edge:Gutter measurement'];
        try { writeInspectionRecord(record); } catch { return Promise.resolve(false); }
        const save = (async () => {
            let originalSaved = false;
            try {
                const thumbnail = canvas ? thumbnailFrom(canvas) : await makeThumbnail(dataUrl);
                await originalTransaction(record.photos[id].originalKey, dataUrl);
                originalSaved = true;
                const latest = readInspectionRecord();
                if (latest.id !== record.id || latest.photos[id]?.revision !== revision) return false;
                Object.assign(latest.photos[id], { thumbnail, storageStatus: 'saved' });
                writeInspectionRecord(latest);
                return true;
            } catch {
                const latest = readInspectionRecord();
                if (latest.id === record.id && latest.photos[id]?.revision === revision) {
                    // Don't leave a reference to a missing original in a full backup.
                    if (newFieldPhoto && !originalSaved) delete latest.photos[id];
                    else latest.photos[id].storageStatus = 'failed';
                    try { writeInspectionRecord(latest); } catch { /* Error already reported. */ }
                }
                window.dispatchEvent(new CustomEvent('inspection-save-error', { detail: 'The original photo could not be saved on this device. Keep this page open and retry the upload.' }));
                return false;
            }
        })();
        pendingInspectionSaves.add(save);
        save.finally(() => pendingInspectionSaves.delete(save));
        return save;
    },
    damageCaptureLabel,
    captureRoomLabel,
    editPhotoLabel(recordId, id, label) {
        const record = readInspectionRecord();
        const photo = record.photos[id];
        if (record.id !== recordId || !photo) throw new Error('This photo is no longer available.');
        photo.guidedLabel = label;
        photo.guidedLabelEdited = true;
        writeInspectionRecord(record);
    },
    confirmPhotoEvidence(recordId, id, key, label) {
        const record = readInspectionRecord();
        const photo = record.photos[id];
        if (record.id !== recordId || !photo) throw new Error('This photo is no longer available.');
        const confirmation = 'waterEvidenceConfirmed:' + photo.revision;
        const prior = record.notes[confirmation];
        const keys = prior?.room === photo.fieldCaptureShot ? prior.keys : [];
        record.notes[confirmation] = { room: photo.fieldCaptureShot, keys: [...new Set([...keys, key])] };
        if (!photo.guidedLabelEdited || keys.length) photo.guidedLabel = label;
        photo.guidedLabelEdited = true;
        writeInspectionRecord(record);
    },
    labelGuidedPhotos(recordId, labels) {
        const record = readInspectionRecord();
        if (record.id !== recordId) return;
        let changed = false;
        for (const { id, revision, label: proposedLabel } of labels) {
            const label = normalizeGuidedPhotoLabel(proposedLabel);
            const photo = record.photos[id];
            if (photo?.fieldCaptureShot === roofEave.id) continue;
            if ((id.startsWith('guided-photo:') || photo?.fieldCaptureShot) && photo?.revision === revision && !photo.guidedLabelEdited && photo.guidedLabel !== label) {
                photo.guidedLabel = label;
                changed = true;
            }
        }
        if (changed) writeInspectionRecord(record);
    },
    moveFieldPhoto(recordId, id, target, { keepNarration = false, correctedLocation } = {}) {
        const record = readInspectionRecord();
        const photo = record.photos[id];
        if (record.id !== recordId || !photo?.fieldCaptureShot) throw new Error('This photo is no longer available.');
        if (correctedLocation) {
            photo.fieldLocationEdited = true;
            const note = record.observations[photo.fieldCaptureNoteId];
            // A shared note still describes its original set of photos.
            if (note && note.fieldCaptureShot === photo.fieldCaptureShot &&
                !Object.values(record.photos).some(other => other !== photo && other.fieldCaptureNoteId === note.id)) {
                Object.assign(note, {
                    fieldCaptureShot: target.fieldCaptureShot, section: target.section,
                    elevationKey: target.elevationKey, location: correctedLocation
                });
            }
            const confirmed = record.notes['waterEvidenceConfirmed:' + photo.revision];
            if (confirmed?.room === photo.fieldCaptureShot) confirmed.room = target.fieldCaptureShot;
        }
        Object.assign(photo, target);
        if (correctedLocation && photo.guidedLabelEdited) photo.guidedLabel = target.label;
        else {
            delete photo.guidedLabel;
            delete photo.guidedLabelEdited;
        }
        if (!keepNarration) {
            delete photo.fieldCaptureBatch;
            delete photo.fieldCaptureNoteId;
            delete photo.fieldCaptureNarrated;
            delete photo.fieldCaptureCabinet;
        }
        writeInspectionRecord(record);
    },
    // Name a whole provisional section in one write, including photos still
    // saving to IndexedDB and recordings waiting for a transcript.
    nameFieldSection(recordId, capture, previous, place, labelFor, reuseCheck) {
        const record = readInspectionRecord();
        if (record.id !== recordId) throw new Error('The active claim changed. Reopen field capture.');
        const location = { fieldCaptureShot: place.id, section: place.section, elevationKey: place.elevationKey };
        for (const note of Object.values(record.observations)) {
            if (note.fieldCaptureShot === previous.id) Object.assign(note, location, { location: place.label });
            for (const shot of note.cameraShots || []) {
                if (shot.target === previous.id) shot.target = place.id;
            }
        }
        for (const photo of Object.values(record.photos)) {
            if (photo.fieldCaptureShot !== previous.id) continue;
            const label = labelFor(photo.fieldCaptureNarrated && record.observations[photo.fieldCaptureNoteId]?.details, photo);
            Object.assign(photo, location, { label });
            const guided = reuseCheck(record.notes['fieldPhotoReview:' + photo.revision]);
            if (!photo.guidedLabelEdited) {
                if (guided) photo.guidedLabel = guided;
                else delete photo.guidedLabel;
            } else if (photo.guidedLabel?.startsWith(previous.label + ' · ')) {
                photo.guidedLabel = labelFor() + photo.guidedLabel.slice(previous.label.length);
            }
        }
        record.notes.fieldCapture = capture;
        writeInspectionRecord(record);
    },
    async saveFieldRecording(recordId, observation, audio) {
        const id = inspectionId();
        const audioKey = recordId + ':field-audio:' + id;
        const save = (async () => {
            await originalTransaction(audioKey, audio);
            const record = readInspectionRecord();
            if (record.id !== recordId) throw new Error('The active claim changed. Reopen field capture.');
            // The room may have been named during the audio write.
            if (typeof observation === 'function') observation = observation();
            record.observations[id] = {
                ...observation, id, audioKey, audioPending: true, source: 'Inspector note',
                updatedAt: new Date().toISOString()
            };
            writeInspectionRecord(record);
            return id;
        })();
        pendingInspectionSaves.add(save);
        try { return await save; }
        finally { pendingInspectionSaves.delete(save); }
    },
    async getPhoto(id) {
        const photo = readInspectionRecord().photos[id];
        return photo?.originalKey ? originalTransaction(photo.originalKey) : null;
    },
    flush() { return Promise.all([...pendingInspectionSaves]); },
    isSaving() { return pendingInspectionSaves.size > 0; },
    deleteReviewItem(kind, id) {
        if (!['photos', 'observations'].includes(kind)) throw new Error('Unknown item type.');
        if (pendingInspectionSaves.size) throw new Error('Wait for your photos to finish saving, then try again.');
        const record=readInspectionRecord(), item=record[kind][id];
        if (!item) throw new Error('This item is no longer in the record.');
        record.deletedItems ||= {};
        const token=inspectionId();
        const index = Object.keys(record[kind]).indexOf(id);
        record.deletedItems[token]={kind,id,item,index,deletedAt:new Date().toISOString()};
        delete record[kind][id];
        if (kind==='observations' && record.notes.fieldDraft?.id===id) delete record.notes.fieldDraft;
        writeInspectionRecord(record);
        window.dispatchEvent(new CustomEvent('inspection-item-deleted',{detail:{kind,id}}));
        return token;
    },
    restoreReviewItem(token) {
        const record=readInspectionRecord(), entry=record.deletedItems?.[token];
        if (!entry) throw new Error('This deleted item is no longer available.');
        if (record[entry.kind][entry.id]) throw new Error('A newer item uses this location. It was not overwritten.');
        // Capture order determines the numbers in Field review. Older deleted
        // items did not store a position, so keep their append behavior.
        const items = Object.entries(record[entry.kind]);
        const index = Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : items.length;
        items.splice(index, 0, [entry.id, entry.item]);
        record[entry.kind] = Object.fromEntries(items);
        delete record.deletedItems[token];
        writeInspectionRecord(record);
    },
    saveObservation(value, { clearDraft = true, fieldPhotoLocation, relatedBatches = [] } = {}) {
        const record = readInspectionRecord();
        const id = value.id || inspectionId();
        record.observations[id] = { ...value, id, source: 'Inspector note', updatedAt: new Date().toISOString() };
        if (fieldPhotoLocation && value.fieldCaptureBatch) {
            for (const photo of Object.values(record.photos)) {
                if ((photo.fieldCaptureBatch !== value.fieldCaptureBatch && !relatedBatches.includes(photo.fieldCaptureBatch)) ||
                    (photo.fieldCaptureShot !== 'auto' && photo.fieldCaptureNoteId !== id &&
                        !(fieldPhotoLocation.fieldCaptureNarrated && !photo.fieldCaptureNoteId))) continue;
                if (photo.fieldLocationEdited) {
                    photo.fieldCaptureNoteId = id;
                    continue;
                }
                if (photo.fieldCaptureShot !== fieldPhotoLocation.fieldCaptureShot) {
                    delete photo.guidedLabel;
                    delete photo.guidedLabelEdited;
                }
                Object.assign(photo, fieldPhotoLocation, { fieldCaptureNoteId: id });
            }
        }
        if (clearDraft) delete record.notes.fieldDraft;
        writeInspectionRecord(record);
        return id;
    },
    sectionState(section, status, reason = '') {
        const record = readInspectionRecord();
        record.sectionStates[section] = { status, reason, updatedAt: new Date().toISOString() };
        writeInspectionRecord(record);
    },
    property(value) { const record = readInspectionRecord(); record.property = value; writeInspectionRecord(record); },
    removePhoto(section, label, id = `${section}:${label}`) {
        const record = readInspectionRecord();
        if (section === 'Shingles' && record.photos[`Ridge:${label}`]) id = `Ridge:${label}`;
        delete record.photos[id];
        writeInspectionRecord(record);
    },
    markNotPresent(section, label, note = 'Not present') {
        const record = readInspectionRecord();
        const id = `${section}:${label}`;
        record.absences[id] = { section, label, note, recordedAt: new Date().toISOString() };
        delete record.photos[id];
        writeInspectionRecord(record);
    },
    note(key, value) {
        const record = readInspectionRecord();
        record.notes[key] = value;
        writeInspectionRecord(record);
    },
    clear() { localStorage.removeItem(INSPECTION_STORE_KEY); }
};

window.addEventListener('beforeunload', event => {
    if (pendingInspectionSaves.size) { event.preventDefault(); event.returnValue = ''; }
});
