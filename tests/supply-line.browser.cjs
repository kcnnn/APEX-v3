const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#typeOpeningNote').tap();
        await page.locator('#openingText').fill('Water loss in the bathroom.');
        await page.locator('#openingFallback button').tap();
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        await page.context().setOffline(true);
        await page.locator('#openCamera').tap();
        await page.getByText('Recording on this device…', { exact: true }).waitFor();
        for (const count of ['1 photo', '2 photos', '3 photos']) {
            await page.locator('#shutter').tap();
            await page.locator('#progressText').getByText(count + ' captured').waitFor();
        }
        await page.locator('#closeCamera').tap();
        await page.getByText('Voice recording saved on this device.').waitFor();
        const queued = await page.evaluate(() => Object.values(InspectionStore.get().observations).find(note => note.audioPending));
        const shots = queued.cameraShots;
        assert.equal(shots.length, 3);
        // Recognize the same component in both views, but the close crops alone
        // cannot establish its location. Identify frames independently of request order.
        const images = await page.evaluate(async () => {
            const { photoReviewImage } = await import('./inspection-risk-photo.js');
            return Promise.all(Object.keys(InspectionStore.get().photos).map(id => photoReviewImage(InspectionStore, { id }, 2200)));
        });
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            const reply = result => route.fulfill({ json: { output_text: JSON.stringify(result) } });
            if (request.text.format.name === 'inspection_section_check') return reply({ signals: [] });
            if (request.text.format.name !== 'inspection_photo_check') return route.fulfill({ status: 503 });
            const index = images.indexOf(request.input[0].content.find(item => item.type === 'input_image').image_url);
            assert.notEqual(index, -1);
            const basin = index === 2;
            return reply({
                issue: '', view: 'Close-up', subject: basin ? 'Sink' : 'Supply line',
                waterArea: '', waterFraming: 'detail', waterEvidence: basin ? [] : ['supply-line']
            });
        });
        // One phrase, timed to the second shutter, describes the pair. The next
        // phrase changes the subject while the inspector stays in the same room.
        const segments = [
            { start: shots[1].at / 1000, text: 'This is the supply line in the vanity under the sink.' },
            { start: shots[2].at / 1000, text: "Here's the sink basin." }
        ];
        const text = segments.map(segment => segment.text).join(' ');
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route('https://api.openai.com/v1/audio/transcriptions', async route => {
            await held;
            await route.fulfill({ json: { text, segments } });
        });
        await page.context().setOffline(false);
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            return Object.values(record.photos).every(photo => record.notes['fieldPhotoReview:' + photo.revision]);
        });
        release();
        await page.waitForFunction(id => InspectionStore.get().observations[id]?.audioPending === false, queued.id);
        await page.waitForFunction(segments => {
            const record = InspectionStore.get();
            return Object.values(record.photos).slice(1).every((photo, i) =>
                record.notes['fieldPhotoReview:' + photo.revision]?.context?.includes(segments[i].text));
        }, segments);
        const notes = await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .filter(note => note.fieldCaptureShot === 'water-bathroom').map(note => note.details));
        assert.equal(notes.join(' '), text, 'sharing a label must not duplicate the dictated note');
        const supply = 'Bathroom · Vanity · Under sink · Supply line';
        const expected = [supply, supply, 'Bathroom · Sink'];
        const thumbnails = page.locator('#reviewThumbnails .review-thumbnail span');
        await page.locator('#reviewButton').tap();
        assert.deepEqual(await thumbnails.allTextContents(), expected);
        await page.reload();
        await page.locator('#reviewButton').tap();
        assert.deepEqual(await thumbnails.allTextContents(), expected);
        await page.goto(base + '/inspection-review.html');
        const report = page.locator('#reviewContent .review-photo h3');
        await report.last().waitFor();
        assert.deepEqual(await report.allTextContents(), expected);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
