const roomNames = ['Bathroom', 'Primary bathroom', 'Hall bathroom', 'Guest bathroom', 'Upstairs bathroom',
    'Downstairs bathroom', 'Kitchen', 'Laundry room', 'Living room', 'Bedroom', 'Hallway', 'Dining room',
    'Family room', 'Office', 'Garage', 'Basement', 'Utility room', 'Attic', 'Foyer'];

export const waterRooms = roomNames.map(label => ({
    id: 'water-' + label.toLowerCase().replaceAll(' ', '-'), label, section: 'Miscellaneous', waterRoom: true
}));

export function spokenWaterRoomNames(text) {
    const numbers = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const pattern = /\b(?:(?:primary|master|hall|guest|upstairs|downstairs|(?:daughter|son|child|kid)s?|[\p{L}][\p{L}-]*['’]s)\s+)?(?:bath\s?room|kitchen|laundry room|living room|bedroom|hallway|dining room|family room|office|garage(?! door)|basement|utility room|attic|foyer)\b(?:\s+(?:number\s+)?(?:\d+|one|two|three|four|five)\b)?/giu;
    return [...text.matchAll(pattern)].filter(match =>
        !/\b(?:not|rather than|beside|next to|across from|looking into|outside of)\s+(?:the\s+)?$/i.test(text.slice(0, match.index)))
        .map(([name]) => name.replace(/\s+(?:number\s+)?(\d+|one|two|three|four|five)$/i, (_, n) =>
            ' ' + (numbers[n.toLowerCase()] || n)));
}

const tasks = [
    ['overview', 'Overview', 'Take a room overview showing the affected area in context.'],
    ['supply-line', 'Supply line', 'Photograph the reported leak source and its connection under the sink.'],
    ['moisture', 'Moisture meter reading', 'Use a moisture meter and photograph the readable display against the material tested.'],
    ['hinge', 'Cabinet hinge', 'Take a close-up of the cabinet hinge and how it mounts.'],
    ['drawer', 'Drawer construction', 'Take a close-up of the drawer box, a joint, or a slide.'],
    ['baseboard', 'Baseboard measurement', 'Photograph the baseboard profile with a readable tape measure.'],
    ['casing', 'Door casing measurement', 'If present, photograph the door casing profile with a readable tape measure.'],
    ['texture', 'Wall texture', 'Take a close-up of the drywall texture or smooth finish.']
].map(([key, label, text]) => ({ key, label, text }));

export const waterEvidenceLabel = key => tasks.find(task => task.key === key)?.label;
export const manualWaterChecks = {
    moisture: 'Readable moisture meter display',
    baseboard: 'Baseboard with a readable tape measure',
    casing: 'Door casing with a readable tape measure',
    drawer: 'Drawer construction'
};
export const drawerFeatures = ['box', 'joint', 'slide'];

// A drawer caption can come from the shutter prompt or narration. It is a
// reason to check the image, never evidence in its own right.
export function drawerCandidate(photo, context, subject) {
    if (photo.qualityWarning) return false;
    return photo.fieldCaptureTask === 'water-drawer' || subject === 'Drawer construction' ||
        waterNarrationSubject(context) === 'Drawer construction' ||
        [photo.guidedLabel, photo.label].some(label => /\bdrawers?\b/i.test(label));
}

export function drawerArea(cabinet, context) {
    return cabinet === 'Separate cabinet' || waterNarrationArea(context) === 'Separate cabinet' ? 'Separate cabinet' : '';
}

export const waterTrimKeys = ['baseboard', 'casing'];
const trimWords = /\b(?:casings?|door[ -]?(?:trim|mou?lding)|trim (?:on|around) (?:the )?door|base[ -]?boards?|tape measure|measuring tape)\b/i;

// These are reasons to inspect the image, never proof of a measurement. A
// tight shot of vertical casing next to drywall may be classified as Wall.
export function needsTrimCheck(photo, context, subject, evidence, wide = false) {
    if (photo.qualityWarning) return false;
    if (waterTrimKeys.some(key => photo.fieldCaptureTask === 'water-' + key || evidence.includes(key))) return true;
    if (evidence.includes('tape-present') || [subject, context, photo.label, photo.guidedLabel].some(value => trimWords.test(value))) return true;
    if (wide) return false;
    if (subject === 'Wall') return true;
    // Trim in the background of a fixture shot is only a presence cue.
    return (!subject || subject === 'Floor') && waterTrimKeys.some(key => evidence.includes(key + '-present'));
}

// A printed scale mark establishes readability. It is not a claim about
// the actual width of the trim. Accept common fractional and unit formats.
export function verifiedTrim({ tool, trim, aligned, visibleMark }) {
    if (tool !== 'tape' || aligned !== true || !waterTrimKeys.includes(trim) || typeof visibleMark !== 'string') return '';
    const mark = visibleMark.trim().replace(/\s*(?:"|″|”|in\.?|inch(?:es)?|cm|mm)$/i, '');
    const readable = /^(?:\d+(?:\.\d+)?|(?:\d+[\s-]+)?\d+\s*[/⁄]\s*[1-9]\d*|(?:\d+\s*)?[¼½¾⅛⅜⅝⅞])$/u.test(mark);
    return readable ? trim : '';
}

export const waterEvidenceForSubject = subject => tasks.find(task => task.label === subject)?.key;
export const waterVisualPresence = {
    Baseboard: 'baseboard-present', 'Door casing': 'casing-present',
    Cabinet: 'cabinet-present', 'Storage cabinet': 'cabinet-present', Vanity: 'cabinet-present', Wall: 'wall-present'
};
const unverifiedMeasurementSubjects = {
    'Baseboard measurement': 'Baseboard', 'Door casing measurement': 'Door casing',
    'Moisture meter reading': 'Moisture meter'
};
export function waterVisibleSubject(subject, evidence) {
    return Object.hasOwn(unverifiedMeasurementSubjects, subject) && !evidence.has(waterEvidenceForSubject(subject))
        ? unverifiedMeasurementSubjects[subject] : subject;
}

export const waterFixtureSubjects = ['Sink', 'Vanity', 'Cabinet', 'Storage cabinet', 'Toilet', 'Tub', 'Shower', 'Floor', 'Floor carpeting', 'Wall', 'Ceiling',
    'Baseboard', 'Door casing'];
export const waterSubjects = [...tasks.map(task => task.label), ...waterFixtureSubjects, 'Moisture meter'];
export const waterPhotoAreas = ['', 'Under-sink cabinet', 'Separate cabinet'];

export function waterNarrationArea(text) {
    if (/\b(?:under(?:neath)?|beneath|below)[ -](?:(?:the|this) )?(?:(?:hall|primary|master|guest|upstairs|downstairs) )?(?:(?:bathroom|kitchen) )?(?:sink|vanity)\b/i.test(text)) return 'Under-sink cabinet';
    if (/\b(?:(?:linen|medicine|storage|wall(?:-mounted)?|separate|standalone|freestanding) (?:cabinet|cupboard)|(?:cabinet|cupboard) (?:over|above) the toilet|(?:cabinet|cupboard) without a sink)\b/i.test(text)) {
        return 'Separate cabinet';
    }
    if (/\b(?:vanity supply[ -](?:lines?|hoses?)|supply[ -](?:lines?|hoses?) (?:in|inside|to|for) (?:the |this )?vanity)\b/i.test(text)) {
        return 'Under-sink cabinet';
    }
    return '';
}

const detailLabels = {
    'Moisture meter reading': ['Moisture meter'],
    'Cabinet hinge': ['Cabinet', 'Hinge'],
    'Drawer construction': ['Cabinet', 'Drawer construction'],
    'Wall texture': ['Drywall', 'Texture']
};

export function waterRoomPhotoLabel(room, subject, area) {
    const bathroom = /\bbathroom\b/i.test(room.label);
    const underSink = area === 'Under-sink cabinet' && ['Cabinet', 'Vanity', 'Sink', 'Supply line', 'Moisture meter', 'Moisture meter reading'].includes(subject);
    const cabinet = bathroom ? (area === 'Separate cabinet' || subject === 'Storage cabinet' ? 'Storage cabinet' : 'Vanity') : 'Cabinet';
    const location = underSink ? [cabinet, 'Under sink'] : [];
    const detail = (underSink && ['Vanity', 'Sink'].includes(subject) ? [] :
        Object.hasOwn(detailLabels, subject) ? detailLabels[subject] : [subject])
        .map(part => part === 'Cabinet' ? cabinet : part)
        .filter(part => part && !location.includes(part));
    return [room.label, ...location, ...detail].join(' · ');
}

export const waterEvidenceKeys = [...tasks.map(task => task.key), 'cabinet-present', 'baseboard-present', 'casing-present', 'wall-present', 'tape-present'];

export const waterPhotoInstructions = `For interior photos, set waterEvidence to an array of qualifying visible evidence tags. Use only the image to verify each tag. A note, filename, or requested photo is never proof. Rules:
For a narrated room overview, treat incidental flooring, walls, baseboards and casing as background. Report visible trim using baseboard-present or casing-present. Never select a detail just because it appears in the frame. Leave subject empty if there is no clear focal point.
overview: a wide room view showing the layout of the room and the relationship between multiple fixtures, walls, or openings. A shot centered on a sink basin and faucet is a Sink detail, even if the countertop, mirror, or cabinet appears around it. A single cabinet, toilet, doorway, plumbing connection or trim detail is also a component shot. For component shots use view Detail or Close-up and give the dominant visible subject. A context shot showing the floor together with doors and walls is a room overview even when the floor occupies most of the frame. For a photo specifically framed to document the floor itself, use Floor carpeting when installed carpet is clearly visible, or Floor otherwise. A loose rug is not installed carpet. Set waterFraming to "room-context" for an overview, "detail" for an isolated subject, or "" if unclear.
supply-line: the plumbing supply line or connection is clearly visible. Do not infer that it leaked.
moisture: a moisture meter display with a legible reading. A tight crop of the meter is acceptable. Do not require that the probe contact is visible in the same frame.
hinge: a close-up of the cabinet hinge and its mounting.
drawer: a clear detail of any ONE of the drawer box (including its open interior, side or underside), corner joint, or slide/runner. The entire drawer and cabinet need not be visible together. Return both subject "Drawer construction" and waterEvidence tag "drawer" for such a detail. A closed front, pull, cabinet shelf, door hinge or room overview alone does not qualify.
baseboard: readable tape markings aligned with identifiable baseboard trim. A close-up can show just the trim and scale.
casing: readable tape markings across door trim. A close-up can show just the vertical casing face, the edge where it meets textured drywall or the jamb, and a horizontal tape. The numbers may be upside down. Do not classify that as a Wall photo merely because the door is outside the frame.
tape-present: an extended measuring tape is visible, even if the trim type, scale or alignment is uncertain. This alone never verifies a measurement.
wall-present: include when any part of an interior wall, drywall or sheetrock is identifiable, even behind fixtures in a wide shot. Do not require damage.
texture: only a sharp close-up showing surface texture or a visibly smooth wall finish. Use subject "Wall texture" and framing "detail". A wall in an overview qualifies for wall-present only.
cabinet-present, baseboard-present, casing-present, wall-present: return whenever the respective feature is identifiable, even in an overview. A sink alone does not establish cabinetry. When the intended shot is baseboard, casing, or moisture, inspect the relevant tool and trim or display closely. Never require an exact dimension or copy a number from the notes. Report a verified measurement or readable meter both as a subject and with its evidence tag. Use a general subject or leave it blank if the evidence is insufficient. Check for every type of evidence visible in the photo, even if no capture purpose or related note is provided. Use the expected subject, provisional label, and notes to understand the intended shot. When the image clearly shows a different component, return that visible subject and its evidence. A provisional Overview caption by itself does not establish an intended room-wide shot. In a bathroom, label a cabinet with a countertop and sink as Vanity. If the photo shows the plumbing compartment beneath that sink, set waterArea to "Under-sink cabinet". A drawer box, slide or hinge close-up does not establish a separate cabinet or an under-sink location. Keep the intended parent for hardware details. In bathrooms these belong to the vanity unless the inspector identifies different cabinetry or a wider view clearly shows a separate cabinet without a sink. Only then use "Separate cabinet". Never infer a storage cabinet from the absence of a sink in a tight crop. Keep under-sink cabinetry outside bathrooms labeled Cabinet. A sink basin and faucet as the dominant subject is still Sink. Use an empty waterArea when the compartment or separate cabinet is uncertain. Return an empty array for waterEvidence if no tag applies.`;

const sourceMentioned = /\b(?:supply[ -](?:lines?|hoses?)|shut[ -]?off valves?|under[ -]?(?:the )?sink leak|leak(?:ing)? (?:under|beneath) (?:the )?sink)\b/i;

export function waterNarrationSubject(text) {
    if (/\b(?:over[ -]?views?|(?:wide|overall) (?:shots?|views?|photos?|pictures?))\b/i.test(text)) return 'Overview';
    if (/\bvanity (?:with|has) (?:\w+ )?drawers?\b/i.test(text)) return 'Vanity';
    if (/\b(?:moisture meter|moisture reading)\b/i.test(text)) return 'Moisture meter reading';
    // Presence in the background is useful for reminders, not a change
    // from an overview to an intentional trim detail.
    const trim = /\b(base[ -]?boards?|(?:door )?casings?|door[ -]?(?:trim|mou?lding)|trim (?:on|around) (?:the )?door)\b/i.exec(text);
    if (trim && !/\b(?:in the background|in the distance|at the edge|behind me|visible in)\b/i.test(text) &&
        !/\b(?:no|without|not|missing|need to (?:take|photograph|measure)|can see|room has)\b[^.!?]*$/i.test(text.slice(0, trim.index))) {
        const component = /^base/i.test(trim[1]) ? 'Baseboard' : 'Door casing';
        return /\b(?:tape|measur(?:e|ing|ement))\b/i.test(text) ? component + ' measurement' : component;
    }
    const descriptions = [
        [/\b(?:hinge|hinges)\b/i, 'Cabinet hinge'],
        [/\b(?:drawer|drawers|drawer slide)\b/i, 'Drawer construction'],
        [/\b(?:(?:wall|drywall|sheetrock) texture|texture (?:of|on) (?:the )?(?:wall|drywall|sheetrock)|smooth wall)\b/i, 'Wall texture'],
        [sourceMentioned, 'Supply line'],
        [/\bvanity\b/i, 'Vanity'], [/\b(?:cabinet(?:s|ry)?|cupboard)\b/i, 'Cabinet'],
        [/\bcarpet(?:ed|ing)?\b/i, 'Floor carpeting'],
        [/\bfloor(?:ing)?\b/i, 'Floor'], [/\bwall\b/i, 'Wall'],
        [/\bceiling\b/i, 'Ceiling'], [/\bsink\b/i, 'Sink'], [/\btoilet\b/i, 'Toilet'],
        [/\b(?:bathtub|tub)\b/i, 'Tub'], [/\bshower\b/i, 'Shower']
    ];
    return descriptions.find(([pattern]) => pattern.test(text))?.[1];
}

export function waterNarrationCue(text) {
    const subject = waterNarrationSubject(text);
    if (subject === 'Overview') return subject;
    return subject && [subject, waterNarrationArea(text)].filter(Boolean).join(' · ');
}

// A reminder identifies the intended detail. The image check independently
// establishes whether the shot actually documents it, including tool readings.
export function waterPhotoIntent({ task, context, subject, area, verified, useVisibleSubject, cabinet, narrated = true }) {
    // A verified tape identifies the actual trim even if the first pass
    // guessed Wall or the inspector had tapped the other trim reminder.
    const trim = waterTrimKeys.find(key => verified.has(key));
    if (trim) return { subject: waterEvidenceLabel(trim), area: '' };
    const requested = task?.startsWith('water-') && waterEvidenceLabel(task.slice(6));
    const spoken = waterNarrationSubject(context);
    // Photo-specific speech sets the framing. A trim guess on its own
    // can prompt a measurement, but cannot supply the photo's caption.
    if (narrated && spoken === 'Overview' && (!requested || requested === 'Overview')) {
        return { subject: 'Overview', area: '' };
    }
    const isTrim = value => /^(?:Baseboard|Door casing)(?: measurement)?$/.test(value);
    if (!requested && isTrim(spoken)) return { subject: waterVisibleSubject(spoken, verified), area: '' };
    if (isTrim(subject)) {
        if (isTrim(requested)) return { subject: waterVisibleSubject(requested, verified), area: '' };
        subject = requested === 'Overview' || verified.has('overview') ? 'Overview' : '';
    }
    const namedArea = waterNarrationArea(context);
    const hardware = ['Drawer construction', 'Cabinet hinge'];
    const sameCabinet = hardware.includes(requested) && ['Vanity', 'Cabinet', 'Storage cabinet'].includes(subject);
    // A requested detail can refine a general label for the same component.
    // A clearly different component keeps its own label without a warning.
    const sameWall = requested === 'Wall texture' && subject === 'Wall';
    const different = useVisibleSubject || (requested && subject && requested !== subject &&
        unverifiedMeasurementSubjects[requested] !== subject && !sameWall && !sameCabinet);
    if ((!different || sameCabinet) && requested && requested !== 'Overview') {
        subject = waterVisibleSubject(requested, verified);
    } else if (!different && spoken && (!subject ||
        (hardware.includes(spoken) && ['Vanity', 'Cabinet', 'Storage cabinet'].includes(subject)) ||
        (spoken === 'Vanity' && ['Cabinet', 'Storage cabinet'].includes(subject)))) {
        subject = waterVisibleSubject(spoken, verified);
    }
    if (subject === 'Drawer construction') {
        area = drawerArea(cabinet, context);
    } else if (subject === 'Cabinet hinge') {
        // A tight drawer crop cannot establish that there is a different
        // cabinet, or that the drawer is inside the plumbing compartment.
        const separate = namedArea === 'Separate cabinet' || cabinet === 'Separate cabinet' ||
            (!requested && !spoken && !cabinet && area === 'Separate cabinet');
        area = separate ? 'Separate cabinet' : '';
    } else if (!different && namedArea && subject !== 'Overview') {
        area = namedArea;
        if (area === 'Separate cabinet' && subject === 'Vanity') subject = 'Cabinet';
    }
    return { subject, area };
}

// Keep a named cabinet across consecutive hardware shots in this recording.
// Under sink is a compartment, not a parent for the following drawer.
export function narratedCabinet(text, previous) {
    const subject = waterNarrationSubject(text);
    if (waterNarrationArea(text) === 'Separate cabinet') return 'Separate cabinet';
    if (/\bvanity\b/i.test(text) || waterNarrationArea(text) === 'Under-sink cabinet') return 'Vanity';
    if (subject === 'Drawer construction' || subject === 'Cabinet hinge') return previous;
}

export function waterFollowups(room, photos, context, reportedCause, record, signals = []) {
    if (!photos.length && !context && !reportedCause) return [];
    const verified = new Set();
    let casingPhoto = false;
    let drawerPhoto = false;
    for (const photo of photos) {
        const check = record.notes['fieldPhotoReview:' + photo.revision];
        if (!photo.qualityWarning && check?.subjectId === room.id && !check.issue && !check.failed) {
            if (check.waterTrimChecked && (check.waterSubject === 'Door casing' || check.casingDetail)) casingPhoto = true;
            if (check.waterDrawerChecked && drawerCandidate(photo, check.context, check.waterSubject)) drawerPhoto = true;
            (check.waterEvidence || []).forEach(key => {
                if (key === 'overview' && photo.guidedLabelEdited) return;
                const uncheckedTrim = waterTrimKeys.includes(key) && !check.waterVerifiedTrim?.includes(key);
                verified.add(uncheckedTrim ? key + '-present' : key);
            });
        }
        const confirmation = record.notes['waterEvidenceConfirmed:' + photo.revision];
        if (confirmation?.room === room.id) confirmation.keys.forEach(key => verified.add(key));
    }
    // An overview is a framing label the adjuster can supply. Use the photo's own
    // evidence so an overview in another room or an unattached note cannot count.
    const savedOverview = photos.some(photo => {
        const check = record.notes['fieldPhotoReview:' + photo.revision];
        if (photo.qualityWarning || (check?.subjectId === room.id && check.issue)) return false;
        if (photo.guidedLabelEdited) return / · (?:room )?overview$/i.test(photo.guidedLabel);
        const labeled = / · (?:room )?overview$/i.test(photo.guidedLabel || photo.label || '');
        if (labeled) return true;
        if (check?.subjectId === room.id && !check.failed && check.waterSubject && check.waterSubject !== 'Overview') return false;
        const note = record.observations[photo.fieldCaptureNoteId];
        return note?.fieldCaptureShot === room.id && waterNarrationSubject(note.details || '') === 'Overview';
    });
    const reported = pattern => context.split(/[.!?;\n]/).some(clause =>
        pattern.test(clause) && !/\b(?:no|without)\b.*$/i.test(clause.slice(0, clause.search(pattern))));
    const baseboardPresent = verified.has('baseboard-present') || verified.has('baseboard') || signals.includes('baseboard') || reported(/\bbaseboards?\b/i);
    const cabinet = verified.has('cabinet-present') || signals.includes('cabinet') || reported(/\b(?:vanity|cabinet(?:s|ry)?)\b/i);
    const casingAbsent = /\b(?:no|without)\s+(?:any\s+)?(?:door casing|door trim|casing around the door)\b/i.test(context);
    const conditions = {
        overview: !savedOverview,
        'supply-line': sourceMentioned.test(reportedCause) || reported(sourceMentioned) || signals.includes('supply-line'),
        moisture: true,
        hinge: cabinet || verified.has('drawer'),
        drawer: !/\b(?:no drawers?|without drawers?|doors only)\b/i.test(context) &&
            (cabinet || verified.has('hinge')),
        baseboard: baseboardPresent,
        casing: verified.has('casing-present') ||
            (!casingAbsent && (baseboardPresent || signals.includes('casing') || reported(/\b(?:door casing|door trim)\b/i))),
        texture: verified.has('wall-present') || signals.includes('wall') || reported(/\b(?:walls?|drywall|sheetrock)\b/i)
    };
    return tasks.filter(task => (room.waterRoom || task.key === 'texture') && conditions[task.key] && !verified.has(task.key))
        .map(task => ({
            ...task, item: room, kind: 'water-' + task.key,
            text: task.key === 'casing' && casingPhoto
                ? 'Couldn’t verify tape marks across the door casing profile. Tap to retake.'
                : task.key === 'drawer' && drawerPhoto
                    ? 'Couldn’t verify drawer construction. Show the drawer box, joint, or slide, or confirm the photo in Review.'
                    : task.text
        }));
}
