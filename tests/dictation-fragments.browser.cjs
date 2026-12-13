const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

(async () => {
    const browser = await mobileContext();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        const existing = 'The bathroom has a tile floor.';
        const lines = [
            'This is the bathroom overview.',
            'This is the', 'bathroom vanity.',
            'This is the water', 'supply line under the bathroom vanity sink.',
            'The connection is', 'not', 'leaking.',
            'The moisture meter reads', '12.5%.',
            'now', 'hosd', 'not', 'cas w', 'a a a', 'Dry.'
        ];
        await page.addInitScript(lines => {
            const send = window.fetch;
            window.fetch = (url, options) => {
                if (!String(url).startsWith('https://api.openai.com/')) return send(url, options);
                if (!String(url).endsWith('/audio/transcriptions')) return Promise.resolve(new Response('', { status: 503 }));
                window.model = options.body.get('model');
                const segments = lines.map((text, start) => ({ text, start, end: start + 0.9 }));
                return Promise.resolve(new Response(JSON.stringify({ language: 'english', text: lines.join(' '), segments })));
            };
        }, lines);
        await page.goto(base + '/inspection-capture.html');
        const queued = await page.evaluate(async ({ count, existing }) => {
            const room = 'water-bathroom';
            InspectionStore.note('fieldCapture', { loss: 'water', active: room, activeSection: room, waterRoom: room });
            const field = { section: 'Miscellaneous', location: 'Bathroom', fieldCaptureShot: room, dictated: true };
            InspectionStore.saveObservation({ ...field, details: existing });
            // A shutter at each segment boundary exposes fragments being saved as separate notes.
            const image = document.createElement('canvas').toDataURL();
            const cameraShots = [];
            for (let i = 0; i < count; i++) {
                const batch = 'frame-' + i;
                cameraShots.push({ batch, at: i * 1000, target: room });
                const saved = await InspectionStore.recordPhoto(field.section, field.location, image, {
                    id: batch, fieldCaptureShot: room, fieldCaptureBatch: batch
                });
                if (!saved) throw new Error('Could not save ' + batch);
            }
            const id = await InspectionStore.saveFieldRecording(InspectionStore.get().id,
                { ...field, details: '', cameraShots }, new Blob(['test clip'], { type: 'audio/webm' }));
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            return id;
        }, { count: lines.length, existing });
        await page.reload();
        await page.waitForFunction(id => InspectionStore.get().observations[id]?.audioPending === false, queued);
        assert.equal(await page.evaluate(() => window.model), 'whisper-1');
        const { observations, photos } = await page.evaluate(() => InspectionStore.get());
        const expected = [existing, lines[0], 'This is the bathroom vanity.',
            'This is the water supply line under the bathroom vanity sink.',
            'The connection is not leaking.', 'The moisture meter reads 12.5%.', 'Dry.'];
        assert.deepEqual(Object.values(observations).map(note => note.details), expected);
        const frames = Object.values(photos);
        for (const [from, to, phrase, label] of [
            [1, 3, expected[2], 'Bathroom · Vanity'],
            [3, 5, expected[3], 'Bathroom · Vanity · Under sink · Supply line']
        ]) {
            assert.ok(frames.slice(from, to).some(photo => photo.label === label &&
                observations[photo.fieldCaptureNoteId]?.details === phrase), phrase);
        }
        assert.ok(frames.slice(10, 15).every(photo => !photo.fieldCaptureNoteId));
        assert.equal(observations[frames[15].fieldCaptureNoteId].details, 'Dry.');
        await page.reload();
        await page.locator('#reviewButton').tap();
        const review = await page.locator('#reviewNoteList p').allTextContents();
        assert.equal(review.join(' ').replace(/\s+/g, ' ').trim(), expected.join(' '));

        // Earlier builds wrote a separate note for each stray segment. Keep
        // its ID and original for recovery, without publishing it as a finding.
        const older = await page.evaluate(lines => {
            const field = { section: 'Miscellaneous', location: 'Bathroom', fieldCaptureShot: 'water-bathroom', dictated: true };
            const { photos } = InspectionStore.get();
            for (const [index, text] of lines.slice(10).entries()) {
                InspectionStore.saveObservation({ ...field, id: 'old-' + index, details: text,
                    fieldCaptureBatch: photos['frame-' + (index + 10)].fieldCaptureBatch }, {
                    fieldPhotoLocation: { fieldCaptureNarrated: true, fieldCaptureShot: field.fieldCaptureShot }
                });
            }
            InspectionStore.saveObservation({ ...field, id: 'mixed', details: 'No water damage.\n' + lines.slice(10).join('\n') });
            InspectionStore.saveObservation({ ...field, id: 'manual', dictated: false, details: 'cas w' });
            const record = InspectionStore.getForBackup();
            const report = InspectionStore.getForReport();
            return {
                originals: lines.slice(10).map((_, i) => record.observations['old-' + i].originalDictation),
                link: record.photos['frame-11'].fieldCaptureNoteId,
                observations: Object.values(report.observations).map(note => note.details),
                leakedOriginal: JSON.stringify(report).includes('hosd'),
                retained: ['No', 'Wet', 'Dry.', 'PEX', 'PEX B', 'P-trap', 'A/C', '18%', 'Vanity', '3/4 in.',
                    'Not damaged.', 'No leak now.', 'The connection is not leaking.'].every(text => InspectionStore.cleanDictation(text) === text),
                flat: InspectionStore.cleanDictation('Supply line under the sink ' + lines.slice(10).join(' '))
            };
        }, lines.slice(0, 15));
        assert.deepEqual(older.originals, lines.slice(10, 15));
        assert.equal(older.flat, 'Supply line under the sink');
        assert.equal(older.link, 'old-1');
        assert.deepEqual(older.observations, [...expected, 'No water damage.', 'cas w']);
        assert.equal(older.leakedOriginal, false);
        assert.ok(older.retained);
        await page.reload();
        await page.locator('#reviewButton').tap();
        const reopened = await page.locator('#reviewNoteList').innerText();
        assert.doesNotMatch(reopened, /hosd|a a a/);
        assert.equal(reopened.split('cas w').length, 2, 'the typed correction is preserved');
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
