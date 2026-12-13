const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        // Let the fake microphone deliver real audio before stopping each take.
        await page.addInitScript(() => {
            const start = MediaRecorder.prototype.start;
            MediaRecorder.prototype.start = function (...args) {
                window.hasRecordedAudio = false;
                this.addEventListener('dataavailable', event => {
                    if (event.data.size) window.hasRecordedAudio = true;
                });
                return start.apply(this, args);
            };
        });
        const apiCalls = [];
        await context.route('https://api.openai.com/v1/responses', async route => {
            const request = route.request().postDataJSON();
            if (request.text?.format?.name === 'inspection_section_check') {
                return route.fulfill({ json: { output_text: JSON.stringify({ signals: [] }) } });
            }
            if (request.instructions.startsWith('Look only for an identifiable downspout')) {
                return route.fulfill({ json: { output_text: '{"downspoutVisible":false,"evidence":""}' } });
            }
            const content = request.input[0].content;
            const input = JSON.parse(content[1].text);
            apiCalls.push(input);
            // A late transcript can recheck either picture in any order.
            const wide = await page.evaluate(async url => {
                const image = new Image();
                image.src = url;
                await image.decode();
                return image.naturalWidth > image.naturalHeight;
            }, content[2].image_url);
            const details = input.location === 'Roof · Front slope'
                ? { subject: 'Shingle', view: 'Close-up' }
                : wide ? { subject: '', view: 'Overview' } : { subject: 'Window', view: 'Close-up' };
            const text = JSON.stringify({ issue: '', ...details });
            return route.fulfill({ json: { output: [{ content: [{ type: 'output_text', text }] }] } });
        });
        const words = ['Front elevation overview.', 'Roof overview.', 'Front slope, eight hits per square.'];
        let transcriptions = 0;
        await context.route('https://api.openai.com/v1/audio/transcriptions', route => {
            return route.fulfill({ json: { text: words[transcriptions++] || 'Slope overview.' } });
        });
        const baseURL = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        const url = baseURL + '/inspection-capture.html';
        await page.goto(url);
        await page.evaluate(async () => {
            await navigator.serviceWorker.ready;
            InspectionStore.note('fieldCapture', { loss: 'hail', locationWorkflow: 'automatic', active: 'front', ai: true, aiVoice: true, taps: 0 });
            localStorage.setItem('chatgpt_api_key', 'sk-test');
        });
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        await context.setOffline(true);
        await page.reload();
        await page.getByText(/Offline · Photos and notes/).waitFor();
        assert.deepEqual(await page.locator('#subjects summary').allTextContents(), ['Elevations', 'Roof', 'Interior / Other']);
        assert.deepEqual(await page.locator('#subjects details[open] summary').allTextContents(), ['Elevations']);
        const png = await page.evaluate(() => [64, 128].map(width => {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = 64;
            const context = canvas.getContext('2d');
            context.fillStyle = '#777';
            context.fillRect(0, 0, width, 64);
            return canvas.toDataURL('image/png').split(',')[1];
        }));
        const upload = async name => {
            const chooser = page.waitForEvent('filechooser');
            await page.getByRole('button', { name: 'Add photo' }).click();
            await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: Buffer.from(png[name === 'wide.png' ? 1 : 0], 'base64') });
        };
        const finishSection = async () => {
            await page.getByText('Recording on this device…').waitFor();
            await page.waitForFunction(() => window.hasRecordedAudio);
            assert.ok(await page.locator('#photoLocations').isHidden());
            await page.locator('#closeCamera').click();
            await page.locator('#voiceStatus').getByText('Voice recording saved on this device.', { exact: true }).waitFor();
        };
        await page.locator('#photoLocations > summary').click();
        await page.getByRole('button', { name: 'Front elevation', exact: true }).click();
        await upload('wide.png');
        await page.getByText('1 photo captured', { exact: true }).filter({ visible: true }).waitFor();
        await upload('window.png');
        await page.getByText('2 photos captured', { exact: true }).filter({ visible: true }).waitFor();
        await finishSection();
        const roofSection = page.locator('#subjects summary').filter({ hasText: /^Roof$/ });
        await roofSection.click();
        assert.deepEqual(await page.locator('#subjects details[open] summary').allTextContents(), ['Roof']);
        await roofSection.click();
        assert.equal(await page.locator('#subjects details[open]').count(), 0);
        await roofSection.click();
        await page.getByRole('button', { name: 'Roof', exact: true }).click();
        await upload('shingle.png');
        await page.getByText('3 photos captured', { exact: true }).filter({ visible: true }).waitFor();
        await finishSection();
        await page.getByRole('button', { name: 'Front slope', exact: true }).click();
        await page.getByText('Recording on this device…').waitFor();
        await page.waitForFunction(() => window.hasRecordedAudio);
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).press('Space');
        await page.getByText('Voice recording saved on this device.', { exact: true }).waitFor();
        assert.equal(apiCalls.length, 0);
        assert.equal(transcriptions, 0);

        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await page.getByText('Reconnect to finish checking your photos.').waitFor();
        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Roof', exact: true }).click();
        await page.locator('#reviewPhotoLocation').selectOption('front-slope');
        await page.locator('#reviewPhotoDialog').getByRole('button', { name: 'Close' }).click();
        await page.reload();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        const reviewNotes = page.locator('#reviewNoteList');
        const pending = reviewNotes.getByText('Transcription pending.', { exact: true });
        await pending.first().waitFor();
        assert.equal(await pending.count(), 3);
        assert.equal(await reviewNotes.locator('audio, button').count(), 0);
        assert.equal(await page.evaluate(() => Object.keys(InspectionStore.getForReport().observations).length), 0,
            'pending recordings are not inspector observations');
        assert.equal(await page.evaluate(() => Object.values(InspectionStore.get().photos).at(-1).label), 'Roof · Front slope');
        await context.setOffline(false);
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            return Object.values(record.photos).every(photo => photo.guidedLabel &&
                record.notes['fieldPhotoReview:' + photo.revision]?.context) &&
                Object.values(record.observations).some(note => note.hitsPerSquare === 8 && !note.audioPending);
        });
        const photos = await page.evaluate(() => Object.values(InspectionStore.get().photos));
        assert.deepEqual(photos.map(photo => photo.guidedLabel), [
            'Elevation · Front · Overview', 'Elevation · Front · Window · Close-up', 'Roof · Front slope · Shingle · Close-up'
        ]);
        assert.equal(transcriptions, 3);
        await pending.first().waitFor({ state: 'detached' });
        for (const text of words) await reviewNotes.getByText(text, { exact: true }).waitFor();
        assert.equal(await reviewNotes.locator('audio, button').count(), 0);
        assert.deepEqual(await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .filter(note => note.audioKey).map(note => note.details)), words);
        await context.setOffline(true);
        await page.goto(baseURL + '/inspection-review.html');
        await page.getByRole('heading', { name: 'Roof · Front slope · Shingle · Close-up' }).waitFor();
        await page.getByText(/eight hits per square/, { exact: false }).first().waitFor();
        await page.evaluate(async () => {
            const { createBackup, restoreBackup, validateBackup } = await import('./inspection-backup.js');
            const bundle = await createBackup();
            const before = JSON.stringify(InspectionStore.get());
            const room = { id: 'daughter', label: 'Bedroom · Daughter', waterRoom: true };
            const validRooms = structuredClone(bundle);
            validRooms.record.notes.fieldCapture.namedSections = [room];
            validateBackup(validRooms);
            for (const badSections of [{}, [null], [{ id: 'missing-name' }], [{ ...room, label: ' ' }], [room, room]]) {
                const invalid = structuredClone(bundle);
                invalid.record.notes.fieldCapture.namedSections = badSections;
                let rejected = false;
                try { await restoreBackup(invalid); }
                catch { rejected = true; }
                if (!rejected || JSON.stringify(InspectionStore.get()) !== before) {
                    throw new Error('Invalid capture rooms must be rejected before switching inspections.');
                }
            }
            await restoreBackup(bundle);
            const note = Object.values(InspectionStore.get().observations).find(item => item.audioKey);
            const audio = await InspectionStore.readStoredAsset(note.audioKey);
            if (!(audio instanceof Blob) || !audio.size) throw new Error('Voice recording was not restored.');
        });
        await page.goto(url);
        await page.locator('#photoLocations > summary').click();
        assert.deepEqual(await page.locator('#subjects details[open] summary').allTextContents(), ['Roof']);
        await page.getByRole('button', { name: 'Rear slope', exact: true }).click();
        await upload('rear.png');
        await page.locator('#progressText').getByText('4 photos captured').waitFor();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        const assumption = 'Roof: assumed gable based on photos of the front and rear slopes.';
        await page.getByRole('link', { name: 'Open inspection record' }).click();
        await page.locator('#reportRoofForm').getByText(assumption, { exact: true }).waitFor();

        await page.goto(url);
        await page.locator('#photoLocations > summary').click();
        await page.getByRole('button', { name: 'Right slope', exact: true }).click();
        await upload('right.png');
        await page.locator('#progressText').getByText('5 photos captured').waitFor();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await page.getByRole('link', { name: 'Open inspection record' }).click();
        assert.equal(await page.getByText(assumption, { exact: true }).count(), 0);

        await context.setOffline(false);
        await page.goto(url);
        await page.getByRole('button', { name: 'Type a note' }).click();
        const unsaved = 'Saved before the app refresh.';
        await page.getByLabel('Field note', { exact: true }).fill(unsaved);
        await page.evaluate(() => {
            const worker = navigator.serviceWorker;
            Object.defineProperty(worker, 'controller', { configurable: true, value: {} });
            worker.dispatchEvent(new Event('controllerchange'));
            delete worker.controller;
        });
        const reload = page.getByRole('button', { name: 'Reload app' });
        await reload.click();
        await page.getByText('Finish recording or save your note before reloading.').waitFor();
        await page.getByRole('button', { name: 'Save note', exact: true }).click();
        await reload.click();
        await page.waitForURL(/apex-update=/);
        await page.locator('#progressText').getByText('5 photos captured').waitFor();
        const savedRecord = await page.evaluate(() => InspectionStore.get().id);

        // Simulate a stale offline shell and recover using the fresh same-origin URL.
        await page.evaluate(async url => {
            const name = (await caches.keys()).find(key => key.startsWith('apex-inspection-shell-'));
            const cache = await caches.open(name);
            await cache.put(url, new Response('<!doctype html><p>Old cached section picker</p>', {
                headers: { 'Content-Type': 'text/html' }
            }));
        }, url);
        await context.setOffline(true);
        await page.goto(url);
        await page.getByText('Old cached section picker').waitFor();
        await context.setOffline(false);
        await page.goto(url + '?apex-update=section-picker');
        await page.getByRole('button', { name: 'New section', exact: true }).click();
        await page.locator('#shutter:enabled').waitFor();
        assert.equal(await page.locator('#newSectionDialog').isVisible(), false);
        assert.equal(await page.locator('#nameCaptureSection').isVisible(), true);
        assert.equal(await page.evaluate(() => InspectionStore.get().id), savedRecord);
        await page.locator('#progressText').getByText('5 photos captured').waitFor();
        assert.ok(await page.evaluate(text => Object.values(InspectionStore.get().observations)
            .some(note => note.details === text), unsaved));
        assert.deepEqual(errors, []);
        console.log('Offline reload, uploads, reassignment, recorded voice and reconnect labeling passed.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
