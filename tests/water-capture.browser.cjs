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
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            window.SpeechRecognition = class {
                start() {
                    this.onstart();
                    window.narrate = text => this.onresult({
                        results: [Object.assign([{ transcript: text }], { isFinal: true })]
                    });
                }
                stop() { this.onend(); }
            };
        });
        let readable = false;
        let casingMatches = false;
        let regularResult;
        let locationChecks = 0;
        let sinkAudit = false;
        let tape = '';
        let trimDetails = 0;
        let drawerChecks = 0;
        let checkRoomFraming = false;
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            if (request.text?.format?.name === 'inspection_section_check') {
                return route.fulfill({ json: { output_text: JSON.stringify({ signals: [] }) } });
            }
            if (request.text?.format?.name === 'water_overview_check') {
                assert.equal(request.input[0].content.length, 1);
                assert.equal(request.input[0].content[0].type, 'input_image');
                return route.fulfill({ json: { output_text: JSON.stringify({
                    subject: sinkAudit ? 'Sink' : '', roomContext: checkRoomFraming
                }) } });
            }
            if (request.text?.format?.name === 'water_drawer_check') {
                assert.deepEqual(request.input[0].content.map(block => block.type), ['input_image']);
                drawerChecks++;
                return route.fulfill({ json: { output_text: JSON.stringify({
                    feature: drawerChecks === 1 ? 'box' : 'joint', clear: drawerChecks !== 1
                }) } });
            }
            if (request.text?.format?.name === 'water_trim_check') {
                const images = request.input[0].content;
                assert.ok([1, 2].includes(images.length) && images.every(block => block.type === 'input_image'));
                if (images.length === 2) {
                    assert.notEqual(images[0].image_url, images[1].image_url);
                    trimDetails++;
                }
                return route.fulfill({ json: { output_text: JSON.stringify({
                    tool: tape ? 'tape' : 'none', trim: tape || 'unknown', aligned: !!tape, visibleMark: tape ? '3' : ''
                }) } });
            }
            if (request.input[0].content[0].text === 'Expected subject: Risk') {
                return route.fulfill({ json: { output_text: '{"issue":""}' } });
            }
            const evidence = JSON.parse(request.input[0].content[1].text);
            assert.match(request.instructions, /moisture meter display with a legible reading/i);
            assert.ok(request.text.format.schema.properties.waterEvidence.items.enum.includes('texture'));
            let result = {
                issue: '', view: '', subject: '', waterArea: '',
                waterEvidence: ['cabinet-present', 'baseboard-present', 'wall-present']
            };
            if (evidence.capturePurpose === 'water-overview') {
                result = { ...result, subject: 'Toilet', view: 'Close-up', waterFraming: 'detail', waterEvidence: ['overview'] };
            } else if (/hall bathroom overview/i.test(evidence.inspectorNotes)) {
                result = { ...result, subject: 'Floor', view: 'Detail' };
            } else if (sinkAudit && evidence.provisionalLabel === 'Bathroom · Overview') {
                result = { ...result, view: 'Overview', waterEvidence: ['overview'] };
            } else if (evidence.location === 'Unlocated photo') {
                assert.match(request.instructions, /room is unknown/);
                assert.ok(request.text.format.schema.properties.visibleRoom.enum.includes('water-bathroom'));
                assert.ok(!request.text.format.schema.properties.visibleRoom.enum.includes('water-hall-bathroom'));
                locationChecks++;
                result = locationChecks === 2
                    ? { ...result, visibleRoom: 'water-bathroom', view: 'Overview', waterEvidence: ['overview'] }
                    : { ...result, visibleRoom: '', subject: 'Door casing', waterEvidence: [] };
            } else if (evidence.capturePurpose === 'water-moisture') {
                result = { ...result, waterArea: 'Under-sink cabinet', subject: 'Moisture meter reading',
                    waterEvidence: readable ? ['moisture'] : [] };
            } else if (evidence.capturePurpose === 'water-casing') {
                result = casingMatches ? { ...result, waterEvidence: ['casing'] } :
                    { ...result, subject: 'Wall', waterEvidence: [] };
            } else if (regularResult) {
                result = { ...result, ...regularResult };
            }
            return route.fulfill({ json: { output_text: JSON.stringify({
                ...result, downspoutVisible: false, downspoutSizeInches: null, documentedDamage: []
            }) } });
        });
        await page.goto((process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/inspection-capture.html');
        await page.getByRole('button', { name: 'Type opening note' }).click();
        await page.getByLabel('Opening note', { exact: true }).fill('Water loss from a leaking supply line under the hall bathroom sink.');
        await page.getByRole('button', { name: 'Use this note' }).click();
        await page.getByRole('button', { name: 'Open camera' }).click();
        await page.getByText('Listening…', { exact: true }).waitFor();
        await page.evaluate(() => window.narrate('This is the hall bathroom overview.'));
        await page.getByRole('button', { name: 'Take photo', exact: true }).click();
        await page.getByRole('button', { name: 'Stop voice note' }).click();
        const noteField = page.getByRole('textbox', { name: 'Field note' });
        assert.match(await noteField.inputValue(), /hall bathroom overview/);
        await page.getByRole('button', { name: 'Start voice note' }).click();
        await page.evaluate(() => window.narrate('The drywall has a smooth finish.'));
        assert.match(await noteField.inputValue(), /hall bathroom overview\.[\s]+The drywall has a smooth finish/);
        await page.getByRole('button', { name: 'Take photo', exact: true }).click();
        await page.getByRole('button', { name: 'Close camera' }).click();
        const observations = await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .filter(note => note.location === 'Bathroom · Hall').map(note => note.details));
        assert.deepEqual(observations, ['This is the hall bathroom overview.', 'The drywall has a smooth finish.']);
        const photoNotes = await page.evaluate(() => {
            const record = InspectionStore.get();
            return Object.values(record.photos).filter(photo => photo.fieldCaptureShot === 'water-hall-bathroom')
                .map(photo => record.observations[photo.fieldCaptureNoteId]?.details);
        });
        assert.deepEqual(photoNotes, observations);
        const cameraGroups = await page.evaluate(() => Object.values(InspectionStore.get().photos)
            .map(photo => photo.fieldWaterCaptureGroup));
        assert.ok(cameraGroups[0]);
        assert.deepEqual(cameraGroups, [cameraGroups[0], cameraGroups[0]]);

        const followups = page.locator('#fieldFollowups');
        for (const prompt of [/reported leak source/, /moisture meter/, /cabinet hinge/, /drawer box/, /baseboard profile/, /door casing profile/, /wall texture/]) {
            await followups.getByRole('button', { name: prompt }).waitFor();
        }
        assert.equal(await followups.getByRole('button', { name: /room overview/ }).count(), 0);
        await followups.getByRole('button', { name: /Bathroom · Hall · .*wall texture/ }).waitFor();
        const moisture = followups.getByRole('button', { name: /moisture meter/ });
        await moisture.click();
        await page.locator('#cameraPanel').waitFor();
        await page.getByRole('button', { name: 'Take photo', exact: true }).click();
        await page.waitForFunction(() => Object.values(InspectionStore.get().photos).some(photo =>
            photo.fieldCaptureTask === 'water-moisture' &&
            Array.isArray(InspectionStore.get().notes['fieldPhotoReview:' + photo.revision]?.waterEvidence)));
        assert.ok(await page.locator('.capture-details').isHidden());
        await page.locator('#closeCamera').click();
        await moisture.waitFor();
        readable = true;
        await moisture.click();
        await page.getByRole('button', { name: 'Take photo', exact: true }).click();
        await page.waitForFunction(() => Object.values(InspectionStore.get().notes).some(check =>
            check?.waterEvidence?.includes('moisture')));
        await page.getByRole('button', { name: 'Stop voice note' }).click();
        const shutter = page.getByRole('button', { name: 'Take photo', exact: true });
        const takeRegularPhoto = async result => {
            const before = await page.evaluate(() => Object.keys(InspectionStore.get().photos).length);
            regularResult = result;
            await shutter.click();
            await page.waitForFunction(previousCount => {
                const record = InspectionStore.get();
                const photos = Object.values(record.photos);
                const photo = photos.at(-1);
                return photos.length > previousCount && !photo.fieldCaptureTask && !!record.notes['fieldPhotoReview:' + photo.revision];
            }, before);
        };
        // The checklist continues to update in the background without opening
        // a panel underneath the live viewfinder.
        const drawer = followups.locator('button').filter({ hasText: /drawer box/i });
        await takeRegularPhoto({ subject: 'Drawer construction', view: 'Close-up', waterEvidence: [], issue: 'Photo appears blurry' });
        assert.equal(drawerChecks, 0);
        await drawer.waitFor({ state: 'attached' });
        await takeRegularPhoto({ subject: 'Drawer construction', view: 'Close-up', waterEvidence: [] });
        assert.equal(drawerChecks, 1);
        assert.match(await drawer.textContent(), /confirm the photo in Review/);
        await takeRegularPhoto({ subject: 'Cabinet', waterFraming: 'detail', waterEvidence: ['cabinet-present'] });
        assert.equal(drawerChecks, 2);
        await drawer.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => Object.values(InspectionStore.get().photos).at(-1).guidedLabel),
            'Bathroom · Hall · Vanity · Drawer construction');
        const baseboard = followups.locator('button').filter({ hasText: /baseboard profile/ });
        checkRoomFraming = true;
        await takeRegularPhoto({ subject: 'Floor', waterEvidence: ['baseboard-present'] });
        checkRoomFraming = false;
        await takeRegularPhoto({ subject: 'Baseboard measurement', waterEvidence: ['baseboard'] });
        await baseboard.waitFor({ state: 'attached' });
        assert.ok(await baseboard.isHidden());
        assert.equal(await page.evaluate(() => {
            const record = InspectionStore.get();
            const last = Object.values(record.photos).at(-1);
            return last.guidedLabel;
        }), 'Bathroom · Hall');
        await takeRegularPhoto({ issue: 'Photo appears blurry', waterEvidence: ['baseboard'] });
        await baseboard.waitFor({ state: 'attached' });
        tape = 'baseboard';
        await takeRegularPhoto({ subject: 'Baseboard measurement', waterEvidence: ['baseboard'] });
        await baseboard.waitFor({ state: 'detached' });
        tape = '';
        await takeRegularPhoto({ subject: 'Cabinet hinge', waterArea: 'Separate cabinet', waterEvidence: ['hinge'] });
        await takeRegularPhoto({ subject: 'Floor carpeting', waterFraming: 'detail', waterEvidence: [] });

        await page.getByRole('button', { name: 'Review', exact: true }).click();
        const review = page.locator('#reviewFollowups');
        const thumbnails = page.locator('#reviewThumbnails');
        await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Baseboard measurement', exact: true }).waitFor();
        await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Vanity · Under sink · Moisture meter', exact: true }).last().waitFor();
        await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Storage cabinet · Hinge', exact: true }).waitFor();
        await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Floor carpeting', exact: true }).waitFor();
        assert.equal(await page.locator('#exceptions').getByText('Photo appears blurry').count(), 2);
        const casing = review.getByRole('button', { name: /Bathroom · Hall · .*door casing profile/ });
        await casing.click();
        await shutter.click();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            const last = Object.values(record.photos).at(-1);
            return record.notes['fieldPhotoReview:' + last.revision]?.waterSubject === 'Wall';
        });
        assert.equal(await page.locator('#exceptions').getByText(/different subject/i).count(), 0);
        await casing.waitFor();
        await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Wall', exact: true }).last().waitFor();
        casingMatches = true;
        tape = 'casing';
        await casing.click();
        await shutter.click();
        await page.waitForFunction(() => Object.values(InspectionStore.get().notes).some(check =>
            check?.waterEvidence?.includes('casing')));
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        assert.equal(await review.getByRole('button', { name: /baseboard profile|door casing profile/ }).count(), 0);
        assert.ok(trimDetails > 0);
        assert.equal(await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Overview', exact: true }).count(), 2);
        assert.equal(await thumbnails.getByRole('button', { name: 'Bathroom · Hall · Floor', exact: true }).count(), 0);
        await page.locator('#reviewFollowups').getByRole('button', { name: /Bathroom · Hall · .*wall texture/ }).waitFor();
        assert.equal(await page.locator('#reviewFollowups').getByRole('button', { name: /moisture meter/ }).count(), 0);

        // A saved casing photo can be confirmed by the adjuster if the AI check is unavailable.
        await page.evaluate(() => {
            const photo = Object.values(InspectionStore.get().photos).findLast(photo => photo.fieldCaptureTask === 'water-casing');
            const key = 'fieldPhotoReview:' + photo.revision;
            InspectionStore.note(key, { ...InspectionStore.get().notes[key], waterEvidence: [] });
        });
        await page.getByRole('button', { name: 'Back to capture' }).click();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await review.getByRole('button', { name: /door casing profile/ }).waitFor();
        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Bathroom · Hall · Door casing measurement' }).click();
        await page.getByLabel('Confirm what this photo shows').selectOption('casing');
        await page.getByRole('button', { name: 'Confirm evidence' }).click();
        await page.getByRole('button', { name: 'Close', exact: true }).click();
        assert.equal(await review.getByRole('button', { name: /door casing profile/ }).count(), 0);
        // A prior inspection may already have photos that never reached review.
        tape = '';
        await page.evaluate(async () => {
            InspectionStore.startNew();
            InspectionStore.note('fieldCapture', { loss: 'water', active: 'auto', locationWorkflow: 'automatic' });
            const canvas = document.createElement('canvas');
            const image = canvas.toDataURL('image/png');
            for (const [id, group] of [
                ['detail-before', 'camera-1'], ['saved-overview', 'camera-1'], ['detail-after', 'camera-1'],
                ['older-detail-one', undefined], ['older-detail-two', undefined]
            ]) {
                await InspectionStore.recordPhoto('Miscellaneous', 'Unlocated photo', image, {
                    id, fieldCaptureShot: 'auto', fieldWaterCaptureGroup: group
                });
            }
        });
        await page.reload();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await thumbnails.getByRole('button', { name: 'Bathroom · Overview', exact: true }).waitFor();
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            return ['detail-before', 'detail-after'].every(id => record.photos[id].fieldCaptureShot === 'water-bathroom');
        });
        const assign = page.getByRole('button', { name: 'Assign 2 photos', exact: true });
        await assign.waitFor();
        assert.equal(await page.getByLabel('Assign unlocated photos to a room').inputValue(), 'water-bathroom');
        assert.equal(await thumbnails.getByRole('button', { name: 'Unlocated photo', exact: true }).count(), 2);
        await assign.click();
        await page.getByRole('button', { name: 'Confirm photo locations' }).waitFor({ state: 'hidden' });
        assert.equal(await thumbnails.getByRole('button', { name: 'Bathroom', exact: true }).count(), 4);
        assert.equal(await thumbnails.getByRole('button', { name: 'Bathroom · Door casing', exact: true }).count(), 0);
        assert.equal(locationChecks, 5);

        await page.evaluate(async () => {
            InspectionStore.startNew();
            InspectionStore.note('fieldCapture', { loss: 'water', active: 'auto', locationWorkflow: 'automatic' });
            const image = document.createElement('canvas').toDataURL('image/png');
            for (const [id, room, label] of [
                ['bathroom', 'water-bathroom', 'Bathroom'],
                ['ambiguous-detail', 'auto', 'Unlocated photo'],
                ['kitchen', 'water-kitchen', 'Kitchen']
            ]) {
                await InspectionStore.recordPhoto('Miscellaneous', label, image, {
                    id, fieldCaptureShot: room, fieldWaterCaptureGroup: 'multi-room-camera'
                });
            }
        });
        await page.reload();
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await thumbnails.getByRole('button', { name: 'Unlocated photo', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => InspectionStore.get().photos['ambiguous-detail'].fieldCaptureShot), 'auto');
        assert.equal(locationChecks, 6);

        // Revisit a stored overview that was actually a fixture close-up.
        await page.evaluate(async () => {
            const store = InspectionStore;
            store.startNew();
            store.note('fieldCapture', { loss: 'water', active: 'auto', locationWorkflow: 'automatic' });
            const image = document.createElement('canvas').toDataURL();
            const noteId = store.saveObservation({
                section: 'Miscellaneous', fieldCaptureShot: 'water-bathroom', details: 'This is the bathroom overview.'
            });
            await store.recordPhoto('Miscellaneous', 'Bathroom · Overview', image, {
                id: 'saved-sink', fieldCaptureShot: 'water-bathroom', fieldCaptureNoteId: noteId
            });
            await store.recordPhoto('Miscellaneous', 'Bathroom · Overview', image, {
                id: 'prompted-detail', fieldCaptureShot: 'water-bathroom', fieldCaptureTask: 'water-overview'
            });
            const photo = store.get().photos['saved-sink'];
            store.note('fieldPhotoReview:' + photo.revision, {
                issue: '', context: '', subjectId: 'water-bathroom', version: 9, waterSubject: 'Overview', waterEvidence: ['overview']
            });
        });
        sinkAudit = true;
        await page.goto(new URL('inspection-review.html', page.url()).href);
        await page.getByRole('heading', { name: 'Bathroom · Overview', exact: true }).first().waitFor();
        await page.getByRole('link', { name: 'Check photo labels' }).click();
        await thumbnails.getByRole('button', { name: 'Bathroom · Sink', exact: true }).waitFor();
        await thumbnails.getByRole('button', { name: 'Bathroom · Toilet', exact: true }).waitFor();
        const savedCheck = await page.evaluate(() => {
            const record = InspectionStore.get();
            return record.notes['fieldPhotoReview:' + record.photos['saved-sink'].revision];
        });
        assert.equal(savedCheck.waterSubject, 'Sink');
        assert.equal(savedCheck.waterEvidence.includes('overview'), false);
        await review.getByRole('button', { name: /Bathroom · .*room overview/ }).waitFor();
        await page.getByRole('link', { name: 'Open inspection record' }).click();
        await page.getByRole('heading', { name: 'Bathroom · Sink', exact: true }).waitFor();

        // Existing automatic and manually labeled photos remain usable without a photo recheck.
        await page.evaluate(async () => {
            const store = InspectionStore;
            const image = document.createElement('canvas').toDataURL();
            store.note('fieldCapture', { ...store.get().notes.fieldCapture, namedSections: [
                { id: 'section-daughter', label: 'Daughter bedroom', section: 'Miscellaneous', waterRoom: true }
            ] });
            for (const [id, room, label, guidedLabel, guidedLabelEdited] of [
                ['vanity', 'water-bathroom', 'Bathroom', 'Bathroom · Cabinet · Under sink', false],
                ['named-vanity', 'water-hall-bathroom', 'Hall bathroom · Cabinet', undefined, false],
                ['linen', 'water-bathroom', 'Bathroom', 'Bathroom · Cabinet · Linen cabinet', false],
                ['manual', 'water-bathroom', 'Bathroom', 'Bathroom · Cabinet', true],
                ['drawer-a', 'water-bathroom', 'Bathroom', 'Bathroom · Storage cabinet · Drawer construction', false],
                ['drawer-b', 'water-hall-bathroom', 'Bathroom · Hall', 'Bathroom · Hall · Vanity · Under sink · Drawer construction', false],
                ['drawer-manual', 'water-bathroom', 'Bathroom', 'Bathroom · Storage cabinet · Drawer construction', true],
                ['hinge', 'water-bathroom', 'Bathroom', 'Bathroom · Vanity · Under sink · Hinge', false],
                ['kitchen', 'water-kitchen', 'Kitchen · Cabinet · Under sink', undefined, false],
                ['legacy-trim', 'water-bathroom', 'Bathroom · Baseboard · Tape measure', undefined, false],
                ['daughter-overview', 'section-daughter', 'Daughter bedroom · Overview', undefined, false],
                ['daughter-trim', 'section-daughter', 'Daughter bedroom', 'Daughter bedroom · Baseboard · Tape measure', false]
            ]) {
                await store.recordPhoto('Miscellaneous', label, image,
                    { id, fieldCaptureShot: room, guidedLabel, guidedLabelEdited });
                if (id === 'daughter-trim') {
                    const { revision } = store.get().photos[id];
                    store.note('fieldPhotoReview:' + revision, { subjectId: room, waterVerifiedTrim: ['baseboard'] });
                    store.labelGuidedPhotos(store.get().id, [{ id, revision, label: guidedLabel }]);
                }
            }
        });
        for (const label of [
            'Bathroom · Vanity · Under sink', 'Bathroom · Hall · Vanity', 'Bathroom · Cabinet · Linen cabinet',
            'Bathroom · Vanity · Drawer construction', 'Bathroom · Hall · Vanity · Drawer construction',
            'Bathroom · Storage cabinet · Drawer construction', 'Bathroom · Vanity · Hinge',
            'Bathroom · Cabinet', 'Kitchen · Cabinet · Under sink', 'Bathroom · Baseboard',
            'Bedroom · Daughter · Overview', 'Bedroom · Daughter · Baseboard measurement'
        ]) {
            await page.getByRole('heading', { name: label, exact: true }).waitFor();
        }
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
