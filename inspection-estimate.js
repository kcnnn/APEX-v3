import { estimateLines } from './inspection-scope.js?v=1';

const store = window.InspectionStore;
const panel = document.getElementById('reviewEstimate');
const rows = document.getElementById('estimateRows');
const status = document.getElementById('estimateStatus');
let removed;

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
}

// Store only the adjuster's exceptions. Undo also restores an item entered
// with the old editor, without replacing any unrelated decisions.
function removeItem(id, line) {
    const record = store.get();
    const previous = record.notes.xactimateLines?.[id];
    try {
        store.note('xactimateLines', { ...record.notes.xactimateLines, [id]: null });
        const undo = element('button', 'Undo');
        undo.type = 'button';
        undo.onclick = () => {
            const current = store.get();
            if (current.id !== record.id || current.notes.xactimateLines?.[id] !== null) return;
            try {
                store.note('xactimateLines', { ...current.notes.xactimateLines, [id]: previous });
                status.replaceChildren();
            } catch (error) { status.textContent = error.message; }
        };
        removed = { id, recordId: record.id };
        panel.hidden = false;
        status.replaceChildren(line.description + ' removed.', undo);
    } catch (error) { status.textContent = error.message; }
}

function renderItem(id, line, evidence) {
    const card = element('article', '', 'estimate-line');
    card.append(element('h4', line.description));
    if (line.quantity) card.append(element('span', line.quantity + ' ' + line.unit, 'estimate-quantity'));

    const source = element('div', '', 'estimate-source');
    if (line.code) source.append(line.code);
    else if (line.category) source.append('Category ' + line.category);
    const noteIds = new Set([line.noteId, line.measurementNoteId].filter(Boolean));
    for (const noteId of noteIds) {
        const link = element('a', noteId === line.noteId ? 'Note' : 'Measurement');
        link.href = '#review-note-' + encodeURIComponent(noteId);
        if (source.childNodes.length) source.append(' · ');
        source.append(link);
    }
    if (source.childNodes.length) card.append(source);
    const remove = element('button', 'Remove', 'review-manage');
    remove.type = 'button';
    remove.onclick = () => removeItem(id, line);
    card.append(remove);
    const photos = new Set([...noteIds].flatMap(key => evidence.byNote.get(key) || []));
    appendReviewPhotoLinks(card, [...photos]);
    return card;
}

function render() {
    const record = store.getForReport();
    const lines = estimateLines(record);
    const evidence = reviewPhotoEvidence(record);
    const areas = new Map();
    if (!removed || removed.recordId !== record.id || record.notes.xactimateLines?.[removed.id] !== null) {
        removed = undefined;
        status.replaceChildren();
    }
    panel.hidden = !lines.size && !removed;
    rows.replaceChildren();
    for (const [id, line] of lines) {
        const key = JSON.stringify([line.area, line.location]);
        if (!areas.has(key)) {
            const group = element('section', '', 'estimate-area');
            const list = element('div', '', 'estimate-list');
            if (line.location) group.append(element('h3', line.location));
            group.append(list);
            rows.append(group);
            areas.set(key, list);
        }
        areas.get(key).append(renderItem(id, line, evidence));
    }
}

window.addEventListener('inspection-record-changed', render);
window.addEventListener('storage', render);
render();
