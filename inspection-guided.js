import { downspoutMaterialRecorded, downspoutPaintRecorded, elevationEdgeImages } from './inspection-downspout-evidence.js';
import { mechanicalDamageFromNotes, dictatedDent } from './inspection-damage-notes.js';
import { preparePhoto } from './photo-import.js';
import { cameraPhotoWarning } from './inspection-photo-quality.js';

const stages = [
    ...['Front', 'Right', 'Rear', 'Left'].map(side => ({
        key: side.toLowerCase(), title: `${side} elevation`, section: 'Elevations', elevationKey: side.toLowerCase()
    })),
    ...[
        ['edge', 'Roof edge', 'Roof edge'],
        ['roof', 'Roof overview', 'Roof overview'],
        ['shingles', 'Shingles and ridge', 'Shingles'],
        ['accessories', 'Roof accessories', 'Accessories'],
        ['hail', 'Hail documentation', 'Hail documentation'],
        ['misc', 'Other observations', 'Miscellaneous'],
        ['interview', 'Insured interview', 'Interview']
    ].map(([key, title, section]) => ({ key, title, section }))
];

const store = window.InspectionStore;
const ui = Object.fromEntries(
    Array.from(document.querySelectorAll('[id^="guided"]'), element => [element.id.slice(6), element])
);
const recordId = store.get().id;
const setting = 'apex-guided-openai';
const photoReviews = new Map();
const downspoutScans = new Map();
const route = new URLSearchParams(location.search);
const requestedStage = stages.findIndex(stage => stage.key === route.get('stage'));
let index = requestedStage >= 0 ? requestedStage : Math.max(0, stages.findIndex(stage => stage.key === store.get().notes.guidedStage));
const initialRecord = store.get();
const requestedNote = initialRecord.observations[route.get('note')];
const requestedPhoto = initialRecord.photos[route.get('photo')];
let linkedNoteId = requestedNote && InspectionField.guidedStageFor(requestedNote) === stages[index].key ? requestedNote.id : '';
let linkedPhotoId = requestedPhoto && InspectionField.guidedStageFor(requestedPhoto) === stages[index].key ? route.get('photo') : '';
if (!linkedNoteId && linkedPhotoId) linkedNoteId = `guided-photo-note:${linkedPhotoId}`;
let importing = false;
const stageReviews = new Map();
const running = new Map();
let timer;
let recognition;
let liveNotes;
let microphoneActive = false;
let continueAfterDictation = false;
let dictationStopTimer;
let cameraStream;
let openingCamera = false;
let takingPhoto = false;
let cameraShots = 0;
let cameraTask;

const current = () => stages[index];
const noteId = stage => linkedNoteId || `guided-note:${stage.key}`;
const enabled = () => localStorage.getItem(setting) === 'enabled';
const usable = photo => !['saving', 'failed'].includes(photo.storageStatus);
const gutterTerm = /\bgutter(?:s|ing)?\b/i;
const downspoutTerm = /\bdown[ -]?spouts?\b/i;
const prescribesCloseUp = check => /\b(?:close[ -]?ups?|zoom(?:ed)?[ -]?in)\b/i.test(check);

function matches(stage, item) {
    if (item.section !== stage.section) return false;
    if (!stage.elevationKey) return true;
    return InspectionField.guidedStageFor(item, '') === stage.key;
}

function evidence(stage = current()) {
    const record = store.get();
    const photos = Object.entries(record.photos).filter(([, photo]) => matches(stage, photo));
    const notes = Object.values(record.observations).filter(note => matches(stage, note) &&
        (note.details?.trim() || note.condition || note.quantity));
    const absences = Object.values(record.absences).filter(item => matches(stage, item));
    const transcript = [
        ...notes.map(window.InspectionField.narrative),
        ...absences.map(item => `${item.label}: ${item.note}`)
    ].join('\n');
    const downspoutReferences = stages.filter(other => other.key !== stage.key).flatMap(other => {
        const measurements = record.notes[`guidedReview:${other.key}`]?.downspoutMeasurements || [];
        return measurements.filter(({ id, revision, sizeInches }) => {
            const photo = record.photos[id];
            return photo && usable(photo) && !photo.qualityWarning && sizeInches > 0 &&
                (photo.revision || photo.capturedAt) === revision;
        }).map(({ summary }) => ({ stage: other.title, summary }));
    });
    // Recheck older measurement labels once in this session when no verified reference has been saved.
    const earlierMeasurementPhotos = downspoutReferences.length ? [] : Object.entries(record.photos)
        .filter(([, photo]) => {
            const label = photo.guidedLabel || photo.label || '';
            return !matches(stage, photo) && usable(photo) && downspoutTerm.test(label) && /\bmeasurement\b/i.test(label);
        });
    const priorGutters = [];
    const earlierGutterPhotos = [];
    if (stage.key === 'edge') {
        for (const earlier of stages.filter(candidate => candidate.elevationKey)) {
            const sightings = record.notes[`guidedReview:${earlier.key}`]?.gutterPhotos || [];
            for (const [id, photo] of Object.entries(record.photos)) {
                if (!matches(earlier, photo) || !usable(photo)) continue;
                const revision = photo.revision || photo.capturedAt;
                if (sightings.some(sighting => sighting.id === id && sighting.revision === revision)) {
                    if (!priorGutters.includes(earlier.title)) priorGutters.push(earlier.title);
                } else if (gutterTerm.test(photo.guidedLabel || photo.label || '')) {
                    earlierGutterPhotos.push({ id, photo, stage: earlier.title });
                }
            }
        }
    }
    const signature = JSON.stringify([14, record.id, stage.key, photos.map(([id, photo]) => [
        id, photo.revision || photo.capturedAt, photo.storageStatus
    ]), transcript, downspoutReferences, earlierMeasurementPhotos.map(([id, photo]) => [id, photo.revision || photo.capturedAt]),
        priorGutters, earlierGutterPhotos.map(({ id, photo }) => [id, photo.revision || photo.capturedAt])]);
    return { stage, photos, transcript, signature, record, downspoutReferences, earlierMeasurementPhotos, priorGutters, earlierGutterPhotos };
}

function renderPhotos() {
    const { photos, record } = evidence();
    ui.Photos.replaceChildren(...photos.map(([id, photo], index) => {
        const item = document.createElement('li');
        const label = photo.guidedLabel || (photo.fieldCaptureShot && photo.label);
        const figure = document.createElement('figure');
        if (photo.thumbnail) {
            const image = document.createElement('img');
            image.src = photo.thumbnail;
            image.alt = '';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'guided-thumbnail';
            button.dataset.photoId = id;
            button.setAttribute('aria-label', `Enlarge ${label || `photo ${index + 1}`}`);
            button.append(image);
            figure.append(button);
        }
        const caption = document.createElement('figcaption');
        caption.textContent = `${label || `Photo ${index + 1}`}${photo.storageStatus === 'failed' ? ' · save failed' : ''}`;
        if (photo.qualityWarning && !record.notes[store.warningKey(id, photo, photo.qualityWarning)]) {
            const warning = document.createElement('span');
            warning.className = 'guided-photo-warning';
            warning.textContent = photo.qualityWarning;
            caption.append(warning);
        }
        figure.append(caption);
        item.append(figure);
        return item;
    }));
}

let viewedPhotoButton;
ui.Photos.addEventListener('click', async event => {
    const button = event.target.closest('button[data-photo-id]');
    const id = button?.dataset.photoId;
    const record = store.get();
    const photo = record.photos[id];
    if (!photo?.thumbnail || ui.PhotoViewer.open) return;

    const label = photo.guidedLabel || photo.label;
    viewedPhotoButton = button;
    ui.PhotoCaption.textContent = label;
    ui.PhotoError.textContent = '';
    ui.PhotoIgnore.hidden = ui.PhotoWarning.hidden = !photo.qualityWarning;
    if (photo.qualityWarning) {
        const key = store.warningKey(id, photo, photo.qualityWarning);
        const showWarning = ignored => {
            ui.PhotoWarning.hidden = !!ignored;
            ui.PhotoWarning.textContent = ignored ? '' : photo.qualityWarning;
            ui.PhotoIgnore.textContent = ignored ? 'Restore warning' : 'Ignore';
        };
        showWarning(record.notes[key]);
        ui.PhotoIgnore.onclick = () => {
            try {
                const latest = store.get();
                if (latest.id !== recordId || !latest.photos[id] || latest.photos[id].revision !== photo.revision) {
                    throw new Error('This photo changed. Reopen it to review the current warning.');
                }
                const ignore = !ui.PhotoWarning.hidden;
                store.note(key, ignore || undefined);
                showWarning(ignore);
                renderPhotos();
            } catch (error) {
                ui.PhotoError.textContent = error.message;
            }
        };
    }
    ui.PhotoLabelForm.hidden = true;
    ui.FullPhoto.src = photo.thumbnail;
    ui.PhotoViewer.showModal();

    let original;
    try { original = await store.getPhoto(id); } catch { /* Keep the available thumbnail. */ }
    if (!ui.PhotoViewer.open || viewedPhotoButton !== button) return;
    if (original) ui.FullPhoto.src = original;
    else ui.PhotoCaption.textContent = `${label} · Thumbnail only`;
});

ui.PhotoEdit.onclick = () => {
    const photo = store.get().photos[viewedPhotoButton?.dataset.photoId];
    if (!photo) return;
    ui.PhotoLabelInput.value = photo.guidedLabel || photo.label;
    ui.PhotoLabelForm.hidden = false;
    ui.PhotoLabelInput.focus();
    ui.PhotoLabelInput.select();
};
ui.PhotoLabelForm.onsubmit = event => {
    event.preventDefault();
    const label = ui.PhotoLabelInput.value.trim();
    if (!label) return;
    try {
        store.editPhotoLabel(recordId, viewedPhotoButton.dataset.photoId, label);
        ui.PhotoCaption.textContent = label;
        ui.PhotoLabelForm.hidden = true;
        ui.PhotoEdit.focus();
    } catch (error) {
        ui.PhotoError.textContent = error.message;
    }
};

ui.PhotoClose.onclick = () => ui.PhotoViewer.close();
ui.PhotoDelete.onclick = () => {
    const id = viewedPhotoButton?.dataset.photoId;
    if (!id) return;
    try {
        ui.PhotoUndo.dataset.token = store.deleteReviewItem('photos', id);
        ui.PhotoUndo.hidden = false;
        ui.PhotoNotice.textContent = 'Photo deleted.';
        ui.PhotoViewer.close();
    } catch (error) {
        ui.PhotoError.textContent = error.message;
    }
};
ui.PhotoUndo.onclick = () => {
    try {
        store.restoreReviewItem(ui.PhotoUndo.dataset.token);
        delete ui.PhotoUndo.dataset.token;
        ui.PhotoUndo.hidden = true;
        ui.PhotoNotice.textContent = 'Photo restored.';
        ui.PhotoNotice.focus();
    } catch (error) {
        ui.PhotoNotice.textContent = error.message;
    }
};
ui.PhotoViewer.addEventListener('close', () => {
    ui.FullPhoto.removeAttribute('src');
    if (viewedPhotoButton && !viewedPhotoButton.isConnected) {
        const replacement = [...ui.Photos.querySelectorAll('button[data-photo-id]')]
            .find(button => button.dataset.photoId === viewedPhotoButton.dataset.photoId);
        (replacement || (ui.PhotoUndo.hidden ? ui.Title : ui.PhotoUndo)).focus();
    }
    viewedPhotoButton = undefined;
});

function downspoutMeasurementLabel(stage, sizeInches) {
    return `${stage.title} · ${sizeInches}-inch downspout · Measurement`;
}


function pendingFollowups(stage, checks) {
    // Opening a request isn't evidence. Hide its duplicate only while framing that shot.
    return cameraStream && stage === current() ? checks.filter(text => text !== cameraTask?.text) : checks;
}

function followupItem(text, position = index) {
    const item = document.createElement('li');
    const isPhotoRequest = /^photograph\b/i.test(text) ||
        (/^(?:take|capture|add|provide|retake|upload|show|document)\b/i.test(text) &&
            /\b(?:photos?|pictures?|images?|close[ -]?ups?|shots?)\b/i.test(text));
    if (!isPhotoRequest) {
        item.textContent = text;
        return item;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'guided-camera-link';
    button.textContent = text;
    button.onclick = () => {
        if (openingCamera || cameraStream || importing || microphoneActive || store.isSaving()) return;
        if (ui.Followups.open) ui.Followups.close();
        if (position !== index) goTo(position);
        const kind = downspoutTerm.test(text) && /\b(?:measur\w*|tape|ruler)\b/i.test(text)
            ? 'downspoutMeasurement' : '';
        const damageTarget = /^Take a close-up of the (.+?)\.?$/i.exec(text)?.[1];
        void openCamera({ text, kind, damageTarget });
    };
    item.append(button);
    return item;
}

function show(message, checks = [], retry = false) {
    ui.Status.textContent = message;
    const snapshot = evidence();
    const mechanicalDamage = mechanicalDamageFromNotes(snapshot.transcript);
    const review = stageReview(snapshot);
    if (mechanicalDamage && (review?.signature !== snapshot.signature || review.error)) {
        checks = [...new Set([mechanicalDamageReminder(mechanicalDamage), ...checks])];
    }
    const pending = pendingFollowups(snapshot.stage, checks);
    ui.Checks.replaceChildren(...pending.map(text => followupItem(text)));
    if (!message && !pending.length) ui.Status.textContent = 'No follow-ups flagged.';
    ui.Retry.hidden = !retry;
    ui.Enable.hidden = !window.isAPIKeyConfigured() || enabled();
    ui.Setup.hidden = !!window.isAPIKeyConfigured();
    ui.Pause.hidden = !enabled();
}

function controls() {
    const cameraActive = openingCamera || !!cameraStream;
    const busy = importing || cameraActive || microphoneActive;
    ui.Back.disabled = index === 0 || busy;
    ui.OpenFollowups.disabled = busy || store.isSaving();
    ui.Camera.disabled = ui.Upload.disabled = busy;
    ui.Mic.disabled = cameraActive || importing || !(window.SpeechRecognition || window.webkitSpeechRecognition);
    ui.Shutter.disabled = !ui.Preview.videoWidth || importing || takingPhoto;
    ui.Done.disabled = importing || takingPhoto;
}

function mount(focus = false) {
    const stage = current();
    cameraTask = undefined;
    ui.CameraTask.textContent = '';
    ui.NativeCamera.hidden = true;
    ui.Progress.textContent = `Stage ${index + 1} of ${stages.length}`;
    ui.Title.textContent = stage.title;
    const setupRoute = new URLSearchParams({ stage: stage.key });
    if (linkedPhotoId) setupRoute.set('photo', linkedPhotoId);
    else if (linkedNoteId) setupRoute.set('note', linkedNoteId);
    ui.Setup.href = 'api-setup.html?' + setupRoute;
    ui.Notes.value = store.get().observations[noteId(stage)]?.details || '';
    ui.NoteContext.textContent = linkedPhotoId ? 'Add a note to this photo.' : linkedNoteId ? 'Editing a saved observation.' : '';
    ui.CaptureStatus.textContent = ui.NavStatus.textContent = ui.CameraQuality.textContent = '';
    ui.MicStatus.textContent = (window.SpeechRecognition || window.webkitSpeechRecognition)
        ? '' : 'Dictation is unavailable in this browser. You can type your observations.';
    ui.Next.textContent = index === stages.length - 1 ? 'Review open items' : `Next · ${stages[index + 1].title}`;
    controls();
    renderPhotos();
    scheduleCheck();
    if (focus) ui.Title.focus();
}

function saveNotes(dictated = false) {
    const stage = current();
    const record = store.get();
    const id = noteId(stage);
    const existing = record.observations[id];
    if (record.id !== recordId || (!existing && !ui.Notes.value.trim())) return;
    if (existing?.details === ui.Notes.value && (!dictated || existing.dictated)) return;
    store.saveObservation({
        ...existing, id, section: stage.section, elevationKey: existing?.elevationKey || stage.elevationKey,
        photoId: existing?.photoId || linkedPhotoId || undefined,
        location: existing?.location ?? (stage.elevationKey ? '' : stage.title), details: ui.Notes.value, dictated: dictated || existing?.dictated
    }, { clearDraft: false });
}

async function capture(files, qualityWarning = '') {
    if (!files.length || importing) return;
    const { stage, photos } = evidence();
    const task = cameraTask;
    importing = true;
    controls();
    scheduleCheck();
    let count = 0;
    const errors = [];
    try {
        for (const file of files) {
            try {
                ui.CaptureStatus.textContent = `Saving photo ${count + errors.length + 1} of ${files.length}…`;
                const prepared = await preparePhoto(file, message => { ui.CaptureStatus.textContent = message; });
                if (store.get().id !== recordId) throw new Error('The active inspection changed. Reload this workspace.');
                const number = photos.length + count + 1;
                const label = `${stage.title} · Photo ${number}`;
                const captureTask = count === 0 ? task?.kind : '';
                const damageTarget = count === 0 ? task?.damageTarget : undefined;
                const guidedLabel = captureTask === 'downspoutMeasurement' ? stage.title + ' · Downspout'
                    : damageTarget ? store.damageCaptureLabel(stage.title, damageTarget) : undefined;
                const saved = await store.recordPhoto(stage.section, label, prepared.dataUrl, {
                    captureTask, guidedLabel, damageTarget,
                    id: `guided-photo:${crypto.randomUUID()}`,
                    elevationKey: stage.elevationKey, convertedFrom: prepared.convertedFrom, qualityWarning
                });
                if (!saved) throw new Error('Photo could not be saved. Add it again.');
                count++;
                if (cameraTask === task) {
                    cameraTask = undefined;
                    ui.CameraTask.textContent = '';
                }
            } catch (error) {
                errors.push(error.message);
            }
        }
    } finally {
        importing = false;
        ui.CaptureStatus.textContent = [
            count && `${count} ${count === 1 ? 'photo' : 'photos'} saved on this device.`,
            ...new Set(errors)
        ].filter(Boolean).join(' ');
        controls();
        scheduleCheck(0);
    }
    return count;
}

async function askOpenAI(system, content, signal) {
    const response = await sendOpenAIRequest({
        apiKey: window.getAPIKey(), signal,
        payload: {
            model: window.API_CONFIG.MODEL, max_tokens: 1800, system,
            messages: [{ role: 'user', content }]
        }
    });
    if (!response.ok) throw new Error(`OpenAI returned HTTP ${response.status}. Check your connection and API settings.`);
    const data = await response.json();
    if (data.status === 'incomplete') throw new Error('OpenAI returned an incomplete check.');
    const raw = getAITextContent(data).replace(/^```(?:json)?\s*|\s*```$/gi, '');
    return JSON.parse(raw);
}

const shingleInspectionGuidance = 'A shingle intentionally lifted to inspect its underside, check whether a ridge cap was field-cut, or perform a test is inspection documentation. A lifted edge or exposed underside alone does not show a loose shingle, damage, or a need for repair. Field-cut describes how the shingle was made. Preserve distinct damage only when independently visible or reported by the inspector.';

async function inspectPhoto(id, photo, signal) {
    const key = `${id}:${photo.revision || photo.capturedAt}`;
    if (photoReviews.has(key)) return photoReviews.get(key);
    const original = await store.getPhoto(id);
    const image = original || photo.thumbnail;
    if (!image) throw new Error('A saved photo could not be opened. Add a replacement or remove it from Review record.');
    const { mediaType, base64Data } = parseDataUrl(await window.resizeImageForAPI(image, 1600, 1600));
    const result = await askOpenAI(
        `Describe visible property-inspection evidence. ${shingleInspectionGuidance} Return JSON with summary (string), downspoutVisible (boolean), downspoutMeasurementVisible (boolean), downspoutSizeInches (number or null), downspoutPainted (boolean or null), and gutterVisible (boolean), plus visibleDamage (array of {"description":"short damage and location phrase","needsCloseUp":boolean}). Include only damage with a visible physical indication in this photo, such as a puncture, dent, tear, or break. For example, "siding puncture left of the window". Treat annotations as pointers, never evidence by themselves. Exclude shadows, seams, routine inspection handling, and uncertain artifacts. Set needsCloseUp only when the damage is visible but this photo does not already show it in sufficient detail. Use an empty array if there is no visible damage. Set gutterVisible and downspoutVisible true only for components clearly identifiable in this individual photo. Drip edge, fascia, and exposed underlayment alone are not gutters or downspouts. Identify features and their locations, defects if visible, unusable blur, exposure, framing or unreadable markings if evident, and whether a ruler/tape and the edges of a downspout are visible together in a readable close-up. Set downspoutSizeInches only when you can read the measurement across the downspout between the tape hook or starting reference and the opposite edge in inches. Read the mark at the edge, not just the nearest visible numeral. Use null if the endpoints or scale are unclear. Do not infer nominal size or convert a standard profile to a guessed dimension. Set downspoutPainted to null unless the image clearly shows a painted coating or a clearly identifiable bare finish. Color alone never determines whether it is painted. For visible downspouts, describe confirmed material (such as aluminum, plastic/PVC, steel, or other), paint finish, shape and color in summary only when clear; distinguish shadow and lighting from actual color, and state when either feature is unknown. Keep uncertain details uncertain. Return only JSON.`,
        [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } },
            { type: 'text', text: original ? 'Inspect this photo.' : 'This is a legacy low-resolution thumbnail. Flag unreadable details.' }
        ], signal);
    if (typeof result?.summary !== 'string' || !result.summary.trim() ||
        typeof result.downspoutVisible !== 'boolean' || typeof result.downspoutMeasurementVisible !== 'boolean' ||
        typeof result.gutterVisible !== 'boolean' || !Array.isArray(result.visibleDamage) ||
        result.visibleDamage.some(item => typeof item?.description !== 'string' || !item.description.trim() ||
            typeof item.needsCloseUp !== 'boolean')) {
        throw new Error('OpenAI returned an incomplete photo assessment.');
    }
    if (photo.qualityWarning || !result.downspoutVisible || !result.downspoutMeasurementVisible ||
        !Number.isFinite(result.downspoutSizeInches) || result.downspoutSizeInches <= 0) {
        result.downspoutSizeInches = null;
        result.downspoutMeasurementVisible = false;
    }
    photoReviews.set(key, result);
    return result;
}

async function scanForDownspout(id, photo, signal) {
    const key = `${id}:${photo.revision || photo.capturedAt}`;
    if (downspoutScans.has(key)) return downspoutScans.get(key);
    const image = await store.getPhoto(id) || photo.thumbnail;
    const { mediaType, base64Data } = parseDataUrl(await window.resizeImageForAPI(image, 2400, 2400));
    const edges = await elevationEdgeImages(image).catch(() => []);
    const result = await askOpenAI(
        'Look specifically for a downspout in this elevation photo. The first image is the full view; any additional images are enlarged left and right edges of that same photo. Trace both outside corners and wall edges from the eaves or gutter toward the ground. Look for narrow vertical drain pipes, elbows or offsets, including pipes painted the same color as the siding or partly obscured. A visible segment is enough when its shape or connection identifies it as a downspout. Distinguish it from corner trim, shadows, and conduit. Return only JSON with downspoutVisible (boolean) and summary (a short description of the visual evidence and any clearly visible color or type). Use false if the photo does not show identifiable evidence.',
        [{ type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } }, ...edges], signal);
    if (typeof result?.downspoutVisible !== 'boolean' || typeof result.summary !== 'string' ||
        (result.downspoutVisible && !result.summary.trim())) {
        throw new Error('The focused downspout check was incomplete. Retry the stage check.');
    }
    downspoutScans.set(key, result);
    return result;
}

const stageEvidence = {
    edge: 'Roof edge overview and underlayment details when applicable. Ask about gutters only with visible gutter evidence.',
    roof: 'Wide views that document each safely accessible roof slope.',
    shingles: 'Ridge and shingle details, including the underside when the notes describe it.',
    accessories: 'Identify visible accessories. Request missing markings only when needed to document a named finding.',
    hail: 'Document the test square and recorded findings when hail testing was performed.',
    misc: 'Document the items described by the inspector.',
    interview: 'Document reported observations and distinguish them from inspector findings.'
};
const labelViews = new Set(['Overview', 'Close-up', 'Measurement', 'Detail']);

async function damagePhotoEvidence([id, photo]) {
    const image = await store.getPhoto(id) || photo.thumbnail;
    const { mediaType, base64Data } = parseDataUrl(await window.resizeImageForAPI(image, 1600, 1600));
    return { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } };
}

async function hasMatchingDamageDetail(photos, sourceIndex, description, transcript, signal) {
    const alternatives = photos.filter((_, index) => index !== sourceIndex);
    if (!alternatives.length) return false;
    const source = sourceIndex === null ? null : await damagePhotoEvidence(photos[sourceIndex]);
    for (let start = 0; start < alternatives.length; start += 5) {
        const candidates = alternatives.slice(start, start + 5);
        const content = [
            { type: 'text', text: JSON.stringify({ flaggedDamage: description, inspectorNotes: transcript }) }
        ];
        if (source) content.push({ type: 'text', text: 'Reference photo showing the flagged damage.' }, source);
        for (const [index, candidate] of candidates.entries()) {
            content.push({ type: 'text', text: `Candidate photo ${index + 1}:` }, await damagePhotoEvidence(candidate));
        }
        const result = await askOpenAI(
            'Verify whether an existing candidate photo already documents the flagged damage described in the inspector’s notes or shown in the reference photo, when provided. Compare the images directly. Use component position, nearby landmarks, and inspector notes to match the same spot across wide and tight views. For example, a close view of a door dent at the lower-right corner can satisfy a wider door photo even if the detail was labeled only Door. A whole-door image or a close-up label alone is not enough: the specific dent or mark at the reported location must be visibly discernible. A different dent on the same door or a crop where the mark cannot be seen does not count. Notes are context, not photographic evidence. Return only JSON with matchingPhoto set to the 1-based candidate number or null, damageClearlyVisible set to true only when the actual mark and location are visible, closeViewOfDamage set to true only when the photo is framed on the damage area rather than just showing the whole component, and visualEvidence describing that mark and its position. For inspector-reported mechanical denting or mechanical damage, a match must be a close view of the specific damage. If uncertain use null and false.',
            content, signal);
        if (result?.matchingPhoto === null) continue;
        if (!Number.isInteger(result?.matchingPhoto) || result.matchingPhoto < 1 || result.matchingPhoto > candidates.length) {
            throw new Error('The damage photo comparison was incomplete. Retry the stage check.');
        }
        const requiresDamageView = /\bmechanical (?:dents?|denting|damage)\b/i.test(description);
        if (result.damageClearlyVisible === true && (!requiresDamageView || result.closeViewOfDamage === true) &&
            typeof result.visualEvidence === 'string' && result.visualEvidence.trim()) return true;
    }
    return false;
}

function mechanicalDamageReminder(description) {
    return `Take a close-up of the ${description}.`;
}

async function runCheck(snapshot, signal) {
    const photos = snapshot.photos.filter(([, photo]) => usable(photo));
    const assessments = [];
    for (const [id, photo] of photos) {
        assessments.push({ photo: assessments.length + 1, ...await inspectPhoto(id, photo, signal) });
    }
    if (snapshot.stage.elevationKey && !assessments.some(photo => photo.downspoutVisible)) {
        for (const [index, [id, photo]] of photos.entries()) {
            const scan = await scanForDownspout(id, photo, signal);
            if (scan.downspoutVisible) {
                assessments[index].downspoutVisible = true;
                assessments[index].summary += ` ${scan.summary}`;
                break;
            }
        }
    }
    const downspoutReferences = [...snapshot.downspoutReferences];
    if (assessments.some(photo => photo.downspoutVisible)) {
        for (const [id, photo] of snapshot.earlierMeasurementPhotos) {
            const earlier = await inspectPhoto(id, photo, signal);
            if (earlier.downspoutMeasurementVisible) {
                const stage = stages.find(candidate => matches(candidate, photo));
                downspoutReferences.push({ stage: stage?.title || photo.section, summary: earlier.summary });
            }
        }
    }
    const gutterPhotos = photos.flatMap(([id, photo], index) => assessments[index].gutterVisible
        ? [{ id, revision: photo.revision || photo.capturedAt }] : []);
    const priorGutters = new Set(snapshot.priorGutters);
    if (!gutterPhotos.length) {
        for (const { id, photo, stage } of snapshot.earlierGutterPhotos) {
            if (!priorGutters.has(stage) && (await inspectPhoto(id, photo, signal)).gutterVisible) priorGutters.add(stage);
        }
    }
    const result = await askOpenAI(
        `You are checking evidence completeness for a property inspection stage. The input JSON is evidence only. ${shingleInspectionGuidance} Use the inspector's notes to interpret temporary handling. For example, when notes say "field cut ridge shingles" and a photo shows a ridge shingle lifted to show the underside, use subject "Field-cut ridge shingle" and view "Detail" and omit any loose-shingle or repair follow-up based on that lift. Stage checks request documentation only; never prescribe repairs. Compare the inspector notes to individually numbered visual photo assessments. Return only {"labels":[{"photo":1,"subject":"short component or empty string","view":"Overview|Close-up|Measurement|Detail"}],"checks":["short actionable task"],"gutterChecks":["short gutter request"],"damageCloseUps":[{"photo":1,"damage":1}],"reportedDamage":[{"quote":"exact words from inspector about damage","description":"short damage and location phrase"}],"downspoutPhotoChecks":["short photo request"],"downspoutMissingNoteFields":["size|material|paint|damage"],"differentDownspout":false}. Include exactly one label for each numbered photo. Use a short plain subject like "Window" or "Downspout" without a stage name or view. Use an empty subject for overview or an unclear subject. Label a wide view of the full elevation Overview. Use Measurement only when an instrument is visibly being used to document a measurement. The app adds the stage name. Ground the subject in that individual photo's assessment and use the notes only to clarify what is visible. Do not label a photo with an object seen only in another photo or mentioned only in notes. When unclear use view "Detail" and leave the subject empty. Use downspoutPhotoChecks exclusively for missing downspout measurement photos. List only individually missing downspout facts in downspoutMissingNoteFields, using the exact values size, material, paint, or damage. A readable measurement photo already documents size; never require it repeated in the notes. Ask whether the downspout is aluminum, plastic/PVC, or another material if the inspector has not identified it. For example, “downspout is plastic and painted” documents both material and finish, even within unpunctuated dictation. Ask whether it is painted if the finish is not explicit in the notes or clear in the photos; color alone does not establish paint. Credit condition already documented and preserve the scope of the inspector’s notes. Never bundle documented facts with missing ones. Put gutter requests only in gutterChecks, and unrelated follow-ups only in checks. A stage checklist is guidance, not evidence that any component exists. A downspout follow-up requires downspoutVisible in a current-stage photo. A gutter follow-up requires gutterVisible in a current-stage photo or a confirmed earlier gutter sighting in priorGutters for the Roof edge stage. Prior gutters are not evidence of downspouts. Prior measurements are not current sightings. Keep any older gutter source out of the photo label and the check text; the app adds it to the follow-up. Never repeat the same task. Set differentDownspout true only when a downspout in this stage is clearly a different color or type from all documented measurements in earlier evidence or this stage. A different location, shadows, unknown finish, or an uncertain type do not establish a difference. If appearances cannot be compared confidently, use false. Briefly name the clear difference in any follow-up for a different downspout. Use the stage checklist and flag only applicable gaps. A usable overview and a note such as "no damage" can satisfy an elevation. The adjuster chooses how to frame any additional photo. For damage explicitly reported in the inspector notes, always list it in reportedDamage, even if an overview does not show it or you think a close-up already exists. Include a verbatim quote that identifies the damage and a short description with the location if given, such as "dent at the lower-right corner of the door". A general no-damage note does not cancel a specific dent in the same note. Exclude negated damage and deduplicate repeats. The app separately verifies whether any photo documents each report. For other visible damage, use damageCloseUps. If the same issue was reported by the inspector, put it only in reportedDamage. Each request must point to a 1-based photo number and a 1-based visibleDamage item in that photo with needsCloseUp true. Compare all current photos and omit the request if another photo already shows the same damage in enough detail, or if it cannot be documented safely. Group repeat sightings of the same damage into one request. Do not rule out visible damage just because the notes say no damage. Never ask for generic close-ups or put framing requests in other check lists. When there is a concrete documentation gap, name the specific evidence needed and leave the framing to the adjuster. Use photos and notes already supplied as evidence; never ask for information already documented. Flag a retake only if poor quality or framing prevents documenting the needed evidence. When an image differs from the intended shot, label what is visible and request any missing evidence separately. Write each follow-up as one short, verb-first bullet for a phone screen. Aim for 5–12 plain words. Omit the current stage name and explain only what to do. Include a location only when needed to tell similar items apart. Use wording like "Photograph the downspout with a readable tape measure." Keep all necessary evidence requirements. Require a readable tape-measure photo for a downspout visible on the current elevation. A measurement from another elevation can inform roof-edge review, but cannot clear this elevation’s photo reminder. If there is no measurement yet, request one photo showing a readable tape/ruler and missing notes on size, material, painted finish, and damage or no visible damage. On the roof edge, once a measurement is documented, request another only for a clearly different color or type. On elevations, check for the current elevation’s photo. Across stages, avoid repeated notes about the same type except for missing facts about a measurement taken in this stage. Use the supplied downspoutReferences and all photos in this stage as measured evidence. Suppress repeat downspout note requests when only the location differs. If finish or damage cannot be determined, an inspector's explicit uncertainty is acceptable. Match measurements to the correct component/location and never treat a note alone as photographic measurement evidence. For interview and other observations, accept a note without photos if no photographic evidence is called for. Accept an explicit applicable absence or access limitation and never ask the inspector to enter an unsafe area. Do not decide coverage, causation, or claim outcome.`,
        [{ type: 'text', text: JSON.stringify({
            stage: snapshot.stage.title, checklist: stageEvidence[snapshot.stage.key] || 'An elevation overview can be sufficient. Use the notes to identify any specific gaps.',
            notes: snapshot.transcript, photos: assessments, downspoutReferences, priorGutters: [...priorGutters]
        }) }], signal);
    const isCheckList = list => Array.isArray(list) && list.every(check => typeof check === 'string' && check.trim());
    if (!isCheckList(result?.checks) || !isCheckList(result.downspoutPhotoChecks) ||
        !Array.isArray(result.downspoutMissingNoteFields) ||
        result.downspoutMissingNoteFields.some(field => !["size", "material", "paint", "damage"].includes(field)) || !isCheckList(result.gutterChecks) || !Array.isArray(result.damageCloseUps) || !Array.isArray(result.reportedDamage) || typeof result.differentDownspout !== 'boolean') {
        throw new Error('OpenAI returned an incomplete stage check.');
    }
    const downspoutMeasurements = photos.flatMap(([id, photo], index) =>
        assessments[index].downspoutVisible && assessments[index].downspoutMeasurementVisible ? [{
            id, revision: photo.revision || photo.capturedAt, summary: assessments[index].summary,
            sizeInches: assessments[index].downspoutSizeInches
        }] : []);
    const hasMeasurement = downspoutMeasurements.length > 0;
    const hasOtherMeasurement = downspoutReferences.length > 0;
    const hasVisibleDownspout = assessments.some(photo => photo.downspoutVisible);
    const missingElevationMeasurement = Boolean(snapshot.stage.elevationKey) && !hasMeasurement;
    const needsMeasurement = hasVisibleDownspout &&
        (missingElevationMeasurement || result.differentDownspout || (!hasMeasurement && !hasOtherMeasurement));
    const photoChecks = needsMeasurement ? result.downspoutPhotoChecks.filter(check => !prescribesCloseUp(check)) : [];
    const checks = result.checks.filter(check => !gutterTerm.test(check) && !downspoutTerm.test(check) &&
        !/^no (?:actionable )?(?:follow[ -]?ups?|issues|gaps)\b/i.test(check.trim()));
    if (gutterPhotos.length || priorGutters.size) {
        const source = gutterPhotos.length ? '' : ` (seen on ${[...priorGutters].join(', ')})`;
        checks.push(...result.gutterChecks.filter(check => !downspoutTerm.test(check))
            .map(check => source ? `${check.replace(/[.!?]$/, '')}${source}.` : check));
    }
    const needsNotes = hasVisibleDownspout && (result.differentDownspout || hasMeasurement || !hasOtherMeasurement);
    if (needsNotes) {
        const prompts = {
            size: 'Record the downspout size.',
            material: 'Record the downspout material (aluminum, plastic, or other).',
            paint: 'Record whether the downspout is painted.',
            damage: 'Record the downspout’s condition.'
        };
        const missingFields = new Set(result.downspoutMissingNoteFields);
        if (downspoutMaterialRecorded(snapshot.transcript)) missingFields.delete('material');
        else missingFields.add('material');
        const paintRecorded = assessments.some(photo => photo.downspoutVisible && typeof photo.downspoutPainted === 'boolean') ||
            downspoutPaintRecorded(snapshot.transcript);
        if (paintRecorded) missingFields.delete('paint');
        else missingFields.add('paint');

        const widthRecorded = assessments.some(photo => Number.isFinite(photo.downspoutSizeInches)) ||
            /\bdown[ -]?spouts?\b[^.!?;\n]{0,45}\b\d+(?:[./]\d+)?\s*(?:inches?|in\b|mm\b|cm\b)/i.test(snapshot.transcript);
        if (widthRecorded) missingFields.delete('size');
        else if (hasMeasurement) missingFields.add('size');
        checks.push(...[...missingFields].map(field => prompts[field]));
    }
    if ((snapshot.stage.elevationKey || snapshot.stage.key === 'edge') && hasVisibleDownspout) {
        if (needsMeasurement && !photoChecks.length) {
            photoChecks.push('Photograph the downspout with a readable tape measure.');
        }
    }
    const subjects = new Map();
    if (!Array.isArray(result.labels)) throw new Error('OpenAI did not return photo labels. Retry the stage check.');
    for (const entry of result.labels) {
        if (!Number.isInteger(entry?.photo) || entry.photo < 1 || entry.photo > photos.length ||
            subjects.has(entry.photo) || typeof entry.subject !== 'string' || !labelViews.has(entry.view)) {
            throw new Error('OpenAI returned incomplete photo labels. Retry the stage check.');
        }
        const subject = entry.subject.trim().replace(/\s+/g, ' ').slice(0, 60);
        const photo = assessments[entry.photo - 1];
        const unsupported = (gutterTerm.test(subject) && !photo.gutterVisible) ||
            (downspoutTerm.test(subject) && !photo.downspoutVisible);
        subjects.set(entry.photo, unsupported ? ['', 'Detail'] : [subject, entry.view]);
    }
    if (subjects.size !== photos.length) throw new Error('OpenAI missed a photo label. Retry the stage check.');
    const labels = photos.map(([id, photo], index) => {
        const [subject, view] = subjects.get(index + 1);
        const title = snapshot.stage.title;
        if (photo.damageTarget) return { id, revision: photo.revision, label: store.damageCaptureLabel(title, photo.damageTarget) };
        if (assessments[index].downspoutVisible && assessments[index].downspoutMeasurementVisible) {
            return { id, revision: photo.revision, label: downspoutMeasurementLabel(snapshot.stage, assessments[index].downspoutSizeInches) };
        }
        if ((photo.captureTask === 'downspoutMeasurement' || downspoutTerm.test(subject)) &&
            (view === 'Measurement' || /\b(?:measurement|inch(?:es)?)\b/i.test(subject))) {
            return { id, revision: photo.revision, label: title + (assessments[index].downspoutVisible ? ' · Downspout' : ' · Detail') };
        }
        const labelSubject = subject.toLowerCase() === view.toLowerCase() ? '' : subject;
        const includesView = !labelSubject && title.toLowerCase().endsWith(` ${view.toLowerCase()}`);
        return { id, revision: photo.revision, label: [title, labelSubject, includesView ? '' : view].filter(Boolean).join(' · ') };
    });
    const damageChecks = [];
    const checkedDamage = new Set();
    for (const request of result.damageCloseUps) {
        if (!Number.isInteger(request?.photo) || !Number.isInteger(request.damage)) continue;
        const damage = assessments[request.photo - 1]?.visibleDamage[request.damage - 1];
        if (!damage?.needsCloseUp) continue;
        const description = damage.description.trim().replace(/[.!?]+$/, '');
        const key = `${request.photo}:${request.damage}`;
        if (checkedDamage.has(key)) continue;
        checkedDamage.add(key);
        const alreadyDocumented = await hasMatchingDamageDetail(photos, request.photo - 1, description, snapshot.transcript, signal);
        if (!alreadyDocumented) damageChecks.push(`Take a close-up of the ${description}.`);
    }
    const notedMechanicalDamage = mechanicalDamageFromNotes(snapshot.transcript);
    if (notedMechanicalDamage) {
        const detailCandidates = photos.filter(([, photo], index) =>
            photo.damageTarget?.toLowerCase() === notedMechanicalDamage ||
            assessments[index].visibleDamage.some(damage => !damage.needsCloseUp &&
                /\b(?:dent(?:s|ing)?|mechanical damage)\b/i.test(damage.description)));
        if (!await hasMatchingDamageDetail(detailCandidates, null, notedMechanicalDamage, snapshot.transcript, signal)) {
            damageChecks.push(mechanicalDamageReminder(notedMechanicalDamage));
        }
    }
    const reportedDescriptions = [];
    for (const reported of result.reportedDamage) {
        const quote = typeof reported?.quote === 'string' ? reported.quote.trim() : '';
        const description = typeof reported?.description === 'string' ? reported.description.trim().replace(/[.!?]+$/, '') : '';
        if (!quote || !description || !snapshot.transcript.toLowerCase().includes(quote.toLowerCase())) continue;
        const component = /\b(door|siding|gutter|downspout|fascia|panel|trim|window frame)\b/i.exec(notedMechanicalDamage || '')?.[1];
        if (component && /\b(?:dent(?:s|ing)?|mechanical damage)\b/i.test(description) &&
            (description + ' ' + quote).toLowerCase().includes(component.toLowerCase())) continue;
        reportedDescriptions.push(description);
    }
    const fallbackDamage = notedMechanicalDamage ? null : dictatedDent(snapshot.transcript);
    if (fallbackDamage && !reportedDescriptions.some(description =>
        /\bdent(?:s|ing)?\b|\bmechanical damage\b/i.test(description))) {
        reportedDescriptions.push(fallbackDamage);
    }
    for (const description of reportedDescriptions) {
        const key = description.toLowerCase();
        if (checkedDamage.has(key)) continue;
        checkedDamage.add(key);
        const alreadyDocumented = await hasMatchingDamageDetail(photos, null, description, snapshot.transcript, signal);
        if (!alreadyDocumented) damageChecks.push(`Take a close-up of the ${description}.`);
    }
    const otherChecks = [...photoChecks, ...checks].filter(check => !prescribesCloseUp(check));
    return { checks: [...new Set([...damageChecks, ...otherChecks])], labels, downspoutMeasurements, gutterPhotos };
}

function scheduleCheck(delay = 1000) {
    clearTimeout(timer);
    const snapshot = evidence();
    const job = running.get(snapshot.stage.key);
    if (job && (job.signature !== snapshot.signature || importing || microphoneActive || cameraStream || openingCamera)) {
        job.controller.abort();
        running.delete(snapshot.stage.key);
    }
    if (importing || microphoneActive || cameraStream || openingCamera || store.isSaving()) {
        show('Checks resume when you finish capturing.');
    } else if (!window.isAPIKeyConfigured()) {
        show('Set up OpenAI to check this stage.');
    } else if (!enabled()) {
        show('AI checks send stage photos and notes to OpenAI.');
    } else if (!snapshot.transcript.trim()) {
        show('Take photos, then dictate or type your notes.');
    } else if (stageReview(snapshot)?.signature === snapshot.signature) {
        displayReview(stageReview(snapshot));
    } else if (!running.has(snapshot.stage.key)) {
        show('Labeling photos and checking for gaps…');
        timer = setTimeout(() => void check(), delay);
    }
}

function displayReview(review) {
    if (review.error) show(review.error, [], true);
    else if (review.checks.length) show('', review.checks);
    else show('No follow-ups flagged.');
}

async function check() {
    clearTimeout(timer);
    const snapshot = evidence();
    if (!enabled() || !window.isAPIKeyConfigured() || importing || microphoneActive || cameraStream || openingCamera || store.isSaving() || !snapshot.transcript.trim()) return;
    const active = running.get(snapshot.stage.key);
    if (active?.signature === snapshot.signature) return active.promise;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120000);
    const job = { signature: snapshot.signature, controller };
    running.set(snapshot.stage.key, job);
    show('Labeling photos and checking for gaps…');
    job.promise = (async () => {
        let result;
        try {
            result = { signature: job.signature, ...await runCheck(snapshot, controller.signal) };
        } catch (error) {
            result = { signature: job.signature, error: controller.signal.aborted
                ? 'The stage check timed out. Retry when you have a connection.'
                : error instanceof SyntaxError ? 'OpenAI returned an unreadable check. Retry the stage check.' : error.message };
        } finally {
            clearTimeout(timeout);
        }
        if (running.get(snapshot.stage.key) !== job) return;
        running.delete(snapshot.stage.key);
        if (evidence(snapshot.stage).signature !== job.signature) return;
        stageReviews.set(snapshot.stage.key, result);
        if (result.labels) {
            try {
                // A broad workspace stage can include several named field rooms.
                // Preserve the room-specific labels assigned by field capture.
                store.labelGuidedPhotos(snapshot.record.id, result.labels.filter(({ id }) =>
                    !snapshot.record.photos[id]?.fieldCaptureShot));
                store.note(`guidedReview:${snapshot.stage.key}`, {
                    signature: result.signature, checks: result.checks, downspoutMeasurements: result.downspoutMeasurements,
                    gutterPhotos: result.gutterPhotos
                });
            }
            catch {
                result = { signature: job.signature, error: 'Photo labels could not be saved. Retry the stage check.' };
                stageReviews.set(snapshot.stage.key, result);
            }
        }
        if (current().key === snapshot.stage.key) displayReview(result);
        if (ui.Followups.open) renderFollowups();
        return result;
    })();
    return job.promise;
}

function stageReview(snapshot) {
    return stageReviews.get(snapshot.stage.key) || snapshot.record.notes[`guidedReview:${snapshot.stage.key}`];
}

function renderFollowups() {
    const sections = [];
    for (const [position, stage] of stages.entries()) {
        const snapshot = evidence(stage);
        const review = stageReview(snapshot);
        const hasEvidence = snapshot.photos.length || snapshot.transcript.trim();
        let checks = [];
        if (review?.signature === snapshot.signature && !review.error) checks = review.checks;
        else if (hasEvidence) checks = [running.has(stage.key) ? 'Checking this stage…' : 'Stage check pending.'];
        else if (position <= index && (stage.elevationKey || stage.key === 'edge' || stage.key === 'roof')) {
            checks = ['No photos or notes recorded.'];
        }
        checks = pendingFollowups(stage, checks || []);
        if (!checks.length) continue;
        const section = document.createElement('section');
        const heading = document.createElement('h3');
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'field-button';
        jump.textContent = stage.title;
        jump.onclick = () => {
            ui.Followups.close();
            goTo(position);
        };
        heading.append(jump);
        const list = document.createElement('ul');
        for (const check of checks) list.append(followupItem(check, position));
        section.append(heading, list);
        sections.push(section);
    }
    if (sections.length) ui.FollowupList.replaceChildren(...sections);
    else ui.FollowupList.textContent = 'No open items flagged.';
}

function openFollowups() {
    renderFollowups();
    ui.Followups.showModal();
}

ui.OpenFollowups.onclick = openFollowups;
ui.FollowupClose.onclick = () => ui.Followups.close();

function goTo(destination) {
    store.note('guidedStage', stages[destination].key);
    index = destination;
    if (linkedNoteId || linkedPhotoId || route.has('stage')) history.replaceState(null, '', 'inspection-workspace.html');
    linkedNoteId = linkedPhotoId = '';
    mount(true);
}

async function openCamera(task) {
    if (openingCamera || cameraStream || importing || microphoneActive) return;
    cameraTask = task;
    ui.CameraTask.textContent = task?.text || '';
    ui.NativeCamera.hidden = true;
    if (!navigator.mediaDevices?.getUserMedia) {
        ui.NativeCamera.hidden = false;
        ui.CaptureStatus.textContent = 'Live camera is unavailable. Use the device camera or add photos.';
        ui.NativeCamera.focus();
        return;
    }
    openingCamera = true;
    ui.NativeCamera.hidden = true;
    controls();
    scheduleCheck();
    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
        });
        ui.Preview.srcObject = cameraStream;
        ui.CameraPanel.hidden = false;
        cameraShots = 0;
        ui.CameraQuality.textContent = '';
        ui.CaptureStatus.textContent = '';
        ui.CameraPanel.scrollIntoView({ block: 'start' });
        ui.Done.focus({ preventScroll: true });
    } catch {
        ui.NativeCamera.hidden = false;
        ui.CaptureStatus.textContent = 'Could not open the live camera. Allow camera access, use the device camera, or add photos.';
        ui.NativeCamera.focus();
    } finally {
        openingCamera = false;
        controls();
        scheduleCheck(0);
    }
}
ui.Camera.onclick = () => void openCamera();
ui.NativeCamera.onclick = () => {
    ui.CameraInput.click();
    scheduleCheck(0);
};
ui.Preview.onloadeddata = controls;
ui.Shutter.onclick = async () => {
    if (!cameraStream || takingPhoto || !ui.Preview.videoWidth) return;
    takingPhoto = true;
    controls();
    try {
        const canvas = document.createElement('canvas');
        canvas.width = ui.Preview.videoWidth;
        canvas.height = ui.Preview.videoHeight;
        canvas.getContext('2d').drawImage(ui.Preview, 0, 0);
        let qualityWarning = '';
        try { qualityWarning = cameraPhotoWarning(canvas); } catch { /* Camera capture remains available. */ }
        ui.CameraQuality.textContent = qualityWarning;
        const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
        if (!photo) throw new Error('Photo capture failed. Try taking it again.');
        if (await capture([photo], qualityWarning)) {
            cameraShots++;
            ui.CaptureStatus.textContent = `${cameraShots} ${cameraShots === 1 ? 'photo' : 'photos'} taken and saved.`;
        }
    } catch (error) {
        ui.CaptureStatus.textContent = error.message;
    } finally {
        takingPhoto = false;
        controls();
        ui.Shutter.focus();
    }
};
function closeCamera() {
    cameraStream?.getTracks().forEach(track => track.stop());
    cameraStream = undefined;
    ui.Preview.srcObject = null;
    ui.CameraPanel.hidden = true;
    cameraTask = undefined;
    ui.CameraTask.textContent = '';
}
ui.Done.onclick = () => {
    closeCamera();
    controls();
    scheduleCheck(0);
    (ui.Mic.disabled ? ui.Notes : ui.Mic).focus();
};
window.addEventListener('pagehide', closeCamera);
ui.Upload.onclick = () => ui.UploadInput.click();
for (const input of [ui.CameraInput, ui.UploadInput]) {
    input.onchange = () => {
        const files = [...input.files];
        input.value = '';
        void capture(files);
    };
}
ui.Notes.oninput = () => {
    try { saveNotes(); } catch { /* The shared store reports write failures. */ }
    scheduleCheck();
};
ui.Enable.onclick = () => {
    localStorage.setItem(setting, 'enabled');
    scheduleCheck(0);
};
ui.Pause.onclick = () => {
    localStorage.removeItem(setting);
    for (const job of running.values()) job.controller.abort();
    running.clear();
    stageReviews.clear();
    scheduleCheck();
};
ui.Retry.onclick = () => void check();
ui.Back.onclick = () => goTo(index - 1);
function advance() {
    if (store.get().id !== recordId) {
        ui.NavStatus.textContent = 'The inspection changed. Reload this workspace.';
        return;
    }
    try {
        saveNotes();
        const snapshot = evidence();
        if (!stageReview(snapshot) || stageReview(snapshot).signature !== snapshot.signature) void check();
        if (index === stages.length - 1) openFollowups();
        else goTo(index + 1);
    } catch {
        ui.NavStatus.textContent = 'Couldn’t save your progress. Try again.';
    }
}

ui.Next.onclick = () => {
    if (importing || takingPhoto || store.isSaving()) {
        ui.NavStatus.textContent = 'Photos are saving. Tap Next when they finish.';
        return;
    }
    if (openingCamera) {
        ui.NavStatus.textContent = 'Finish the camera permission prompt, then tap Next.';
        return;
    }
    if (cameraStream) {
        closeCamera();
        controls();
    }
    if (recognition) {
        if (continueAfterDictation) return;
        continueAfterDictation = true;
        ui.NavStatus.textContent = 'Finishing dictation…';
        const session = recognition;
        dictationStopTimer = setTimeout(() => {
            finishDictation(session);
            session.abort?.();
        }, 2500);
        try { session.stop(); } catch { finishDictation(session); }
        return;
    }
    advance();
};

function finishDictation(session, cancelled = false) {
    if (recognition !== session) return;
    clearTimeout(dictationStopTimer);
    recognition = undefined;
    liveNotes.finish(cancelled);
    liveNotes = undefined;
    ui.PhotoViewer.before(ui.Photos);
    microphoneActive = false;
    ui.Mic.textContent = 'Dictate notes';
    ui.Mic.setAttribute('aria-pressed', 'false');
    if (ui.MicStatus.textContent === 'Listening…') ui.MicStatus.textContent = 'Dictation ended.';
    controls();
    if (continueAfterDictation) {
        continueAfterDictation = false;
        advance();
    }
    scheduleCheck(0);
}

ui.Mic.onclick = () => {
    if (recognition) {
        recognition.stop();
        return;
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const session = new SpeechRecognition();
    recognition = session;
    session.continuous = true;
    session.interimResults = true;
    session.lang = 'en-US';
    // Keep the mic and transcript together even with several rows of photos.
    ui.MicStatus.after(ui.Photos);
    liveNotes = InspectionField.liveDictation(ui.Notes, () => {
        try { saveNotes(true); } catch { /* The shared store reports write failures. */ }
    });
    session.onresult = event => {
        if (recognition !== session || store.get().id !== recordId) return;
        liveNotes.update(event.results);
    };
    session.onerror = () => {
        if (recognition !== session) return;
        ui.MicStatus.textContent = 'Dictation was interrupted. Try the microphone again or type your observations.';
        finishDictation(session, true);
    };
    session.onend = () => finishDictation(session);
    try {
        session.start();
        if (recognition !== session) return;
        microphoneActive = true;
        ui.Mic.textContent = 'Stop dictation';
        ui.Mic.setAttribute('aria-pressed', 'true');
        ui.MicStatus.textContent = 'Listening…';
        controls();
        scheduleCheck();
    } catch {
        session.onerror();
    }
};

window.addEventListener('inspection-record-changed', () => {
    renderPhotos();
    controls();
    scheduleCheck();
});
window.addEventListener('storage', () => {
    if (store.get().id !== recordId) {
        location.reload();
        return;
    }
    renderPhotos();
    controls();
    scheduleCheck();
});
mount();
