const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

test('existing eaves use one caption while manual details and other roof locations survive', () => {
    const old = { fieldCaptureShot: 'roof-eaves', section: 'Roof overview' };
    const other = { fieldCaptureShot: 'roof', section: 'Roof overview', label: 'Roof · Overview' };
    let saved = JSON.stringify({
        id: 'record', notes: {},
        observations: { n: { ...old, location: 'Eaves', details: 'Drip edge and fascia.' } },
        photos: {
            a: { ...old, label: 'Roof · Eaves · Overview', guidedLabel: 'Roof · Eaves · Shingle · Close-up',
                fieldCaptureNoteId: 'n', revision: 'a1', originalKey: 'original' },
            b: { ...old, label: 'Roof · Eaves', guidedLabel: 'Roof · Eaves · East corner', guidedLabelEdited: true },
            c: other
        }
    });
    const window = { addEventListener() {}, dispatchEvent() {} };
    const localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
    vm.runInNewContext(readFileSync(require.resolve('../inspection-store.js'), 'utf8'), { window, localStorage, CustomEvent: class {} });
    const store = window.InspectionStore;
    store.labelGuidedPhotos('record', [{ id: 'a', revision: 'a1', label: 'Roof · Shingle' }]);
    for (const record of [store.get(), store.getForReport(), store.getForBackup()]) {
        const { a, b, c } = record.photos;
        assert.equal(a.label, 'Roof - Eave');
        assert.equal(a.guidedLabel, undefined);
        assert.equal(a.originalKey, 'original');
        assert.equal(a.section, 'Roof edge');
        assert.equal(record.observations[a.fieldCaptureNoteId].location, a.label);
        assert.equal(record.observations[a.fieldCaptureNoteId].details, 'Drip edge and fascia.');
        assert.equal(b.guidedLabel, 'Roof - Eave · East corner');
        assert.deepEqual({ ...c }, other);
    }
});
