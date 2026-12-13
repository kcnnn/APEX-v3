const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 720 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = constraints => {
                if (constraints.video) window.cameraRequest = constraints.video;
                return getUserMedia(constraints);
            };
            window.SpeechRecognition = class {
                start() {
                    this.onstart();
                    const results = [];
                    window.narrate = (transcript, isFinal = true) => {
                        if (results.at(-1)?.isFinal === false) results.pop();
                        results.push(Object.assign([{ transcript }], { isFinal }));
                        this.onresult({ results });
                    };
                }
                stop() { setTimeout(() => this.onend(), 75); }
            };
        });
        const url = (process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/inspection-capture.html';
        await page.goto(url);
        await page.getByRole('button', { name: 'Start dictation', exact: true }).click();
        await page.evaluate(() => window.narrate('Water loss in the hall', false));
        const openingNote = page.getByRole('textbox', { name: 'Opening note' });
        assert.equal(await openingNote.inputValue(), 'Water loss in the hall');
        assert.equal(await openingNote.evaluate(node => node.readOnly), true);
        await page.evaluate(() => window.narrate('Water loss in the hall bathroom.'));
        await page.getByRole('button', { name: 'Stop dictation', exact: true }).click();
        const picker = page.getByLabel('Go to section', { exact: true });
        const open = page.getByRole('button', { name: 'Open camera' });
        const shutter = page.getByRole('button', { name: 'Take photo', exact: true });
        const takePhoto = async count => {
            await shutter.click();
            await page.locator('#progressText').getByText(count + (count === 1 ? ' photo captured' : ' photos captured'), { exact: true }).waitFor();
        };
        const narrate = async (text, currentStatus = 'Listening…') => {
            await page.getByText(currentStatus, { exact: true }).waitFor();
            await page.evaluate(text => window.narrate(text), text);
            assert.equal(await page.locator('#voiceStatus').innerText(), 'Live dictation');
        };

        await open.waitFor();
        assert.equal(await picker.inputValue(), 'water-hall-bathroom');
        await open.click();
        await narrate('This is the overview.');
        await takePhoto(1);
        assert.deepEqual(await page.evaluate(() => window.cameraRequest), {
            facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }
        });
        await page.getByRole('button', { name: 'Stop voice note' }).click();
        await page.getByText('Voice note saved.', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Start voice note' }).click();
        await page.evaluate(() => window.narrate('Here is the', false));
        const liveNote = page.locator('#captureDock').getByRole('textbox', { name: 'Field note' });
        assert.match(await liveNote.inputValue(), /This is the overview.*\nHere is the$/);
        const liveBounds = await liveNote.boundingBox();
        assert.ok(liveBounds && liveBounds.y >= 0 && liveBounds.y + liveBounds.height <= 720);
        await narrate('Here is the sink.', 'Live dictation');
        await takePhoto(2);
        await page.getByRole('button', { name: 'Close camera' }).click();
        await open.click();
        await narrate('This is the doorway.');
        await takePhoto(3);

        const newSection = page.getByRole('button', { name: 'New section', exact: true });
        const sectionDialog = page.locator('#newSectionDialog');
        const customName = sectionDialog.getByRole('textbox', { name: 'Section name' });
        const startAndName = async () => {
            await newSection.click();
            await page.locator('#shutter:enabled').waitFor();
            assert.ok(await sectionDialog.isHidden());
            await page.locator('#nameCaptureSection').click();
            await sectionDialog.waitFor();
            assert.equal(await customName.isVisible(), false);
            assert.equal(await page.evaluate(() => document.activeElement.matches('input, textarea, [contenteditable]')), false);
        };
        // The bathroom's speech service is still finishing. The next section
        // must bring up its own camera and microphone without another tap.
        await startAndName();
        await sectionDialog.getByRole('button', { name: 'Kitchen', exact: true }).click();
        await sectionDialog.waitFor({ state: 'hidden' });
        assert.equal(await picker.inputValue(), 'water-kitchen');
        await page.locator('#shutter:enabled').waitFor();
        await narrate('Kitchen cabinets are dry.');
        assert.equal(await liveNote.inputValue(), 'Kitchen cabinets are dry.');

        await startAndName();
        await sectionDialog.getByRole('button', { name: 'Custom name', exact: true }).click();
        assert.equal(await customName.evaluate(input => document.activeElement === input && !input.hasAttribute('list')), true);
        await customName.fill('Utility closet');
        await sectionDialog.locator('#newSectionForm button[type="submit"]').click();
        await sectionDialog.waitFor({ state: 'hidden' });
        await page.locator('#cameraTarget').getByText('Utility closet', { exact: true }).waitFor();
        const closetId = await picker.inputValue();
        await narrate('This closet is beside the bathroom.');
        assert.equal(await liveNote.inputValue(), 'This closet is beside the bathroom.');
        await takePhoto(4);
        assert.ok(await picker.isHidden());
        await page.locator('#closeCamera').click();
        await picker.selectOption('water-hall-bathroom');
        await page.locator('#cameraTarget').getByText('Bathroom · Hall', { exact: true }).waitFor();
        const section = page.getByRole('region', { name: 'Bathroom · Hall notes and photo follow-ups' });
        await section.getByText('Here is the sink.', { exact: true }).waitFor();
        await section.getByRole('button', { name: /moisture meter/ }).waitFor();
        assert.equal(await section.getByText('This closet is beside the bathroom.', { exact: true }).count(), 0);
        assert.equal(await section.evaluate(node => node.previousElementSibling.id === 'photoLocations' &&
            node.nextElementSibling.id === 'captureSections'), true);
        await open.click();
        await narrate('This is the vanity.');
        await takePhoto(5);
        await page.getByRole('button', { name: 'Close camera' }).click();
        await page.getByText('Voice note saved.', { exact: true }).waitFor();
        await page.reload();
        assert.equal(await picker.inputValue(), 'water-hall-bathroom');

        const { photos, notes } = await page.evaluate(() => {
            const record = InspectionStore.get();
            return {
                photos: Object.values(record.photos).map(photo => photo.fieldCaptureShot),
                notes: Object.values(record.observations).filter(note => note.fieldCaptureShot)
                    .map(note => [note.fieldCaptureShot, note.details])
            };
        });
        assert.deepEqual(photos, ['water-hall-bathroom', 'water-hall-bathroom', 'water-hall-bathroom', closetId, 'water-hall-bathroom']);
        assert.deepEqual(notes, [
            ['water-hall-bathroom', 'This is the overview.'],
            ['water-hall-bathroom', 'Here is the sink.'],
            ['water-hall-bathroom', 'This is the doorway.'],
            ['water-kitchen', 'Kitchen cabinets are dry.'],
            [closetId, 'This closet is beside the bathroom.'],
            ['water-hall-bathroom', 'This is the vanity.']
        ]);
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        const gallery = page.locator('#reviewThumbnails');
        assert.equal(await gallery.locator('section').filter({ has: page.getByRole('heading', { name: 'Bathroom · Hall', exact: true }) }).locator('img').count(), 4);
        assert.equal(await gallery.locator('section').filter({ has: page.getByRole('heading', { name: 'Utility closet', exact: true }) }).locator('img').count(), 1);

        await page.getByRole('button', { name: 'Back to capture' }).click();
        await picker.selectOption('auto');
        await open.click();
        await narrate('Here is the overview of my daughter’s bedroom.');
        await takePhoto(6);
        await takePhoto(7);
        await takePhoto(8);
        await narrate('This is the wall.', 'Live dictation');
        await page.getByRole('button', { name: 'Stop voice note' }).click();
        await page.locator('#cameraTarget').getByText('Bedroom · Daughter', { exact: true }).waitFor();
        const daughterRoom = await picker.inputValue();
        assert.ok(daughterRoom.startsWith('section-'));
        const clip = await page.evaluate(() => Object.values(InspectionStore.get().photos).slice(-3)
            .map(photo => [photo.fieldCaptureShot, photo.label]));
        assert.deepEqual(clip, [
            [daughterRoom, 'Bedroom · Daughter · Overview'],
            [daughterRoom, 'Bedroom · Daughter · Overview'],
            [daughterRoom, 'Bedroom · Daughter · Wall']
        ]);
        await page.getByRole('button', { name: 'Start voice note' }).click();
        await narrate('This is the carpeting.');
        await takePhoto(9);
        // The final speech callback arrives after the next section has opened.
        await page.locator('#closeCamera').click();
        await picker.selectOption('water-hall-bathroom');
        await page.getByText('Voice note saved.', { exact: true }).waitFor();
        assert.equal(await picker.inputValue(), 'water-hall-bathroom');
        assert.equal(await page.evaluate(() => Object.values(InspectionStore.get().observations).at(-1).fieldCaptureShot), daughterRoom);
        await startAndName();
        await sectionDialog.getByRole('button', { name: 'Custom name', exact: true }).click();
        await customName.fill('Daughter bedroom');
        await sectionDialog.locator('#newSectionForm button[type="submit"]').click();
        assert.equal(await picker.inputValue(), daughterRoom);
        assert.equal(await picker.getByRole('option', { name: 'Bedroom · Daughter', exact: true, includeHidden: true }).count(), 1);
        await page.locator('#shutter:enabled').waitFor();
        await page.getByRole('button', { name: 'Stop voice note' }).waitFor();
        assert.match(await liveNote.inputValue(), /This is the carpeting\.$/);
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        assert.equal(await gallery.getByRole('button', { name: 'Bedroom · Daughter · Overview', exact: true }).count(), 2);
        await gallery.getByRole('button', { name: 'Bedroom · Daughter · Floor carpeting', exact: true }).waitFor();
        await gallery.getByRole('button', { name: 'Bedroom · Daughter · Floor carpeting', exact: true }).click();
        await page.getByLabel('Photo detail').fill('Floor carpeting - Staining');
        await page.getByRole('button', { name: 'Save label' }).click();
        await page.locator('#reviewPhotoTitle').getByText('Bedroom · Daughter · Floor carpeting · Staining').waitFor();
        await page.locator('#reviewPhotoLocation').selectOption('water-hall-bathroom');
        assert.deepEqual(await page.evaluate(() => {
            const record = InspectionStore.get();
            const [id, photo] = Object.entries(record.photos).at(-1);
            InspectionStore.labelGuidedPhotos(record.id, [{ id, revision: photo.revision, label: 'Bedroom · Daughter · Overview' }]);
            return [InspectionStore.get().photos[id].guidedLabel, record.observations[photo.fieldCaptureNoteId].fieldCaptureShot];
        }), ['Bathroom · Hall · Floor carpeting · Staining', 'water-hall-bathroom']);
        await page.locator('#reviewPhotoDialog').getByRole('button', { name: 'Close' }).click();
        await gallery.getByRole('button', { name: 'Bathroom · Hall · Floor carpeting · Staining', exact: true }).waitFor();
        await page.getByRole('button', { name: 'Back to capture' }).click();
        await picker.selectOption('auto');
        await open.click();
        await narrate('The leak extends from the kitchen to the bathroom.');
        await takePhoto(10);
        await takePhoto(11);
        await page.evaluate(() => document.querySelector('#preview').srcObject.getVideoTracks()[0]
            .dispatchEvent(new Event('ended')));
        await page.getByText('Camera interrupted. Open the camera to continue.').waitFor();
        await page.getByText('Voice note saved.', { exact: true }).waitFor();
        assert.deepEqual(await page.evaluate(() => Object.values(InspectionStore.get().photos).slice(-2)
            .map(photo => photo.fieldCaptureShot)), ['auto', 'auto']);

        // A queued microphone recording retains the automatic room even if the
        // adjuster moves to another section before transcription starts.
        await page.evaluate(() => {
            InspectionStore.startNew();
            InspectionStore.note('fieldCapture', {
                loss: 'water', active: 'auto', locationWorkflow: 'automatic', waterRoom: 'water-hall-bathroom',
                sectionOrder: ['water-hall-bathroom', 'water-kitchen']
            });
        });
        await page.reload();
        await page.context().setOffline(true);
        await open.click();
        await page.getByText('Recording on this device…').waitFor();
        await takePhoto(1);
        await page.locator('#closeCamera').click();
        await picker.selectOption('water-kitchen');
        await page.waitForFunction(() => Object.values(InspectionStore.get().observations).some(note => note.audioPending));
        assert.equal(await page.evaluate(() => Object.values(InspectionStore.get().observations)[0].fieldCaptureShot), 'water-hall-bathroom');
        await page.route('https://api.openai.com/v1/audio/transcriptions', route =>
            route.fulfill({ json: { text: 'Here is the sink.' } }));
        await page.route('https://api.openai.com/v1/responses', route =>
            route.fulfill({ json: { output_text: '{"issue":"","view":"Detail","subject":"Sink","waterEvidence":[]}' } }));
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        await page.context().setOffline(false);
        await page.waitForFunction(() => Object.values(InspectionStore.get().observations)[0]?.audioPending === false);
        assert.equal(await page.evaluate(() => Object.values(InspectionStore.get().photos)[0].label), 'Bathroom · Hall · Sink');
        assert.equal(await picker.inputValue(), 'water-kitchen');
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
