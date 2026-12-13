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
            window.MediaRecorder = undefined;
            window.SpeechRecognition = class {
                start() { this.onstart(); }
                stop() { this.onend(); }
            };
        });
        let visibleMark = '';
        let subject = 'Door casing';
        let tapeChecks = 0;
        const requests = [];
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            const reply = result => route.fulfill({ json: { output_text: JSON.stringify(result) } });
            switch (request.text.format.name) {
                case 'inspection_section_check': return reply({ signals: [] });
                case 'water_overview_check': return reply({ subject: 'Door casing', roomContext: false });
                case 'water_trim_check':
                    tapeChecks++;
                    return reply({ tool: 'tape', trim: 'casing', aligned: true, visibleMark });
                case 'inspection_photo_check':
                    requests.push(JSON.parse(request.input[0].content[1].text));
                    // The primary review identifies the trim, but never claims a measurement.
                    return reply({
                        issue: '', subject, view: 'Close-up', waterFraming: 'detail',
                        waterArea: '', waterEvidence: ['casing-present'], documentedDamage: []
                    });
                default: return route.fulfill({ status: 503 });
            }
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.evaluate(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            const room = 'water-bathroom';
            InspectionStore.note('fieldCapture', {
                loss: 'water', locationWorkflow: 'automatic', active: room, activeSection: room, waterRoom: room
            });
            for (const location of ['Bathroom', 'Kitchen']) {
                InspectionStore.saveObservation({
                    section: 'Miscellaneous', location, fieldCaptureShot: 'water-' + location.toLowerCase(),
                    dictated: true, details: 'Here are the baseboards and door casing.'
                });
            }
        });
        await page.reload();
        const capture = page.locator('#fieldFollowups');
        const review = page.locator('#reviewFollowups');
        const reminder = (list, pattern) => list.getByRole('button', { name: pattern });
        const bathroomCasing = /Bathroom · .*door casing/i;
        const kitchenCasing = /Kitchen · .*door casing/i;
        const take = async index => {
            await page.locator('#shutter:enabled').click();
            await page.waitForFunction(i => {
                const record = InspectionStore.get();
                const photo = Object.values(record.photos)[i];
                return photo && record.notes['fieldPhotoReview:' + photo.revision];
            }, index);
            return page.evaluate(i => {
                const record = InspectionStore.get();
                const photo = Object.values(record.photos)[i];
                const check = record.notes['fieldPhotoReview:' + photo.revision];
                return [photo.guidedLabel, check.waterVerifiedTrim, check.waterEvidence.includes('casing')];
            }, index);
        };

        // A general room note and an unverified trim guess cannot label this
        // shot or clear the request. Only the next shot shows a readable tape.
        await reminder(capture, bathroomCasing).waitFor();
        await page.locator('#openCamera').click();
        assert.deepEqual(await take(0), ['Bathroom', [], false]);
        await page.locator('#closeCamera').click();
        await reminder(capture, bathroomCasing).waitFor();
        assert.match(await reminder(capture, bathroomCasing).textContent(), /verify tape marks/i);

        // The inspector takes another ordinary photo without tapping the reminder.
        visibleMark = '2';
        await page.locator('#openCamera').click();
        assert.deepEqual(await take(1), ['Bathroom · Door casing measurement', ['casing'], true]);
        await page.locator('#closeCamera').click();
        assert.equal(await reminder(capture, bathroomCasing).count(), 0);
        await reminder(capture, /Bathroom · .*baseboard/i).waitFor();
        await page.locator('#reviewButton').click();
        assert.equal(await reminder(review, bathroomCasing).count(), 0);
        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Bathroom · Door casing measurement', exact: true }).waitFor();

        // The other room still needs its own photo. This time use the reminder.
        await reminder(review, kitchenCasing).click();
        assert.deepEqual(await take(2), ['Kitchen · Door casing measurement', ['casing'], true]);
        await page.locator('#reviewButton').click();
        assert.equal(await reminder(review, /door casing/i).count(), 0);
        assert.equal(await reminder(review, /baseboard/i).count(), 2);
        assert.deepEqual(requests.map(input => input.capturePurpose), ['', '', 'water-casing']);
        assert.equal(tapeChecks, 3);

        // Late narration can cause a fresh general review of the same frame.
        // Keep the previous independent tape check even if it now sees the adjacent wall.
        subject = 'Wall';
        visibleMark = '';
        await page.evaluate(() => {
            InspectionStore.saveObservation({
                section: 'Miscellaneous', location: 'Bathroom', fieldCaptureShot: 'water-bathroom',
                photoId: Object.keys(InspectionStore.get().photos)[1], details: 'Here is the door casing.'
            });
        });
        await page.reload();
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            const photo = Object.values(record.photos)[1];
            return record.notes['fieldPhotoReview:' + photo.revision]?.context.includes('Here is the door casing.');
        });
        assert.match(requests.at(-1).inspectorNotes, /here is the door casing/i);
        assert.equal(tapeChecks, 3);
        await page.locator('#reviewButton').click();
        assert.equal(await reminder(review, /door casing/i).count(), 0);
        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Bathroom · Door casing measurement', exact: true }).waitFor();
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
