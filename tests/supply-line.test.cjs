const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const storeSource = readFileSync(require.resolve('../inspection-store.js'), 'utf8');
const section = 'water-bathroom';
const short = 'Bathroom · Supply line';
const full = 'Bathroom · Vanity · Under sink · Supply line';
const photo = (offset, guidedLabel = short, extra = {}) => ({
    label: 'Bathroom', guidedLabel, fieldCaptureShot: section, fieldWaterCaptureGroup: 'walk',
    capturedAt: new Date(Date.parse('2026-12-12T11:39:57Z') + offset).toISOString(), ...extra
});
function inspection(photos, notes = {}, observations = {}) {
    let saved = JSON.stringify({ id: 'record', photos, notes, observations });
    const window = { addEventListener() {}, dispatchEvent() {} };
    const localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
    vm.runInNewContext(storeSource, { window, localStorage, CustomEvent: class {} });
    return window.InspectionStore;
}
const labels = record => Object.values(record.photos).map(p => p.guidedLabel || p.label);

test('a late check can fill both sides of a saved sequence without transferring evidence or changing the backup', () => {
    const store = inspection({
        a: photo(0, short, { revision: 'a' }),
        b: photo(1000, short, { revision: 'b' }),
        c: photo(1700, short, { revision: 'c', fieldCaptureTask: 'water-supply-line' })
    });
    assert.deepEqual(labels(store.get()), [short, short, short]);
    const check = { subjectId: section, waterSubject: 'Supply line', waterArea: 'Under-sink cabinet', waterEvidence: ['supply-line'] };
    store.note('fieldPhotoReview:b', check);
    assert.deepEqual(labels(store.get()), [full, full, full]);
    assert.deepEqual(labels(store.getForReport()), [full, full, full]);
    assert.deepEqual(Object.keys(store.get().notes), ['fieldPhotoReview:b']);
    assert.deepEqual(labels(store.getForBackup()), [short, short, short]);
    store.note('fieldPhotoReview:b', { ...check, waterArea: '' });
    assert.deepEqual(labels(store.get()), [short, short, short]);
});

test('a full original caption or the linked phrase can restore a cropped supply-line label', () => {
    for (const source of [{ label: full }, { fieldCaptureNoteId: 'n' }]) {
        const store = inspection({ a: photo(0), b: photo(1000, short, source) }, {}, {
            n: { details: 'This is the supply line in the vanity under the sink.', fieldCaptureShot: section }
        });
        assert.deepEqual(labels(store.getForReport()), [full, full]);
    }
});

test('the eight-second limit stays relative to the original location across reads and saves', () => {
    const store = inspection({ a: photo(-8001), b: photo(-6000), c: photo(0, full), d: photo(8000), e: photo(8001) });
    const expected = [short, full, full, full, short];
    assert.deepEqual(labels(store.get()), expected);
    store.note('other', 'Saved an unrelated note.');
    assert.deepEqual(labels(store.getForReport()), expected);
});

test('edits, other subjects, conflicting notes, missing timing and other sessions interrupt the sequence', () => {
    for (const barrier of [
        { guidedLabelEdited: true }, { fieldLocationEdited: true }, { fieldCaptureShot: 'second-bathroom' },
        { fieldWaterCaptureGroup: 'reopened' }, { fieldCaptureTask: 'water-drawer' },
        { guidedLabel: 'Bathroom · Sink' }, { guidedLabel: 'Bathroom · Vanity · Drawer construction' },
        { fieldCaptureNoteId: 'other' }, { revision: 'other' }, { qualityWarning: 'Photo appears blurry' },
        { capturedAt: 'unknown' }, { fieldWaterCaptureGroup: undefined }
    ]) {
        const store = inspection({ a: photo(0, full), b: photo(500, short, barrier), c: photo(1000) },
            { 'fieldPhotoReview:other': { subjectId: section, waterSubject: 'Toilet' } },
            { other: { details: 'This is the toilet supply line.' } });
        assert.deepEqual(labels(store.get()), [full, barrier.guidedLabel || short, short], JSON.stringify(barrier));
    }
});

test('named bathrooms retain their identifier and a kitchen keeps its cabinet', () => {
    for (const [room, cabinet] of [['Bathroom · Hall', 'Vanity'], ['Kitchen', 'Cabinet']]) {
        const label = [room, cabinet, 'Under sink', 'Supply line'].join(' · ');
        const details = { fieldCaptureShot: 'section-1', label: room };
        const store = inspection({ a: photo(0, label, details), b: photo(900, room + ' · Supply line', details) });
        assert.deepEqual(labels(store.get()), [label, label]);
    }
});
