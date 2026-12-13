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
        await page.addInitScript(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            window.MediaRecorder = undefined;
            window.SpeechRecognition = class {
                start() {
                    const results = [];
                    window.say = transcript => {
                        results.push(Object.assign([{ transcript }], { isFinal: true }));
                        this.onresult({ results });
                    };
                    this.onstart();
                }
                stop() { this.onend(); }
            };
        });
        // Wait for each initial image review before the next shutter. Keep its
        // answer stable when the saved transcript triggers a second review.
        const guesses = ['Baseboard', 'Door casing', '', 'Baseboard', ''];
        const frames = new Map();
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            const reply = result => route.fulfill({ json: { output_text: JSON.stringify(result) } });
            const name = request.text.format.name;
            if (name === 'inspection_section_check') return reply({ signals: [] });
            if (name === 'water_trim_check') return reply({ tool: 'none', trim: 'unknown', aligned: false, visibleMark: '' });
            if (!['inspection_photo_check', 'water_overview_check'].includes(name)) return route.fulfill({ status: 503 });
            const image = request.input[0].content.find(item => item.type === 'input_image').image_url;
            if (!frames.has(image)) frames.set(image, guesses[frames.size]);
            const subject = frames.get(image);
            if (name === 'water_overview_check') return reply({ subject, roomContext: false });
            return reply({
                documentedDamage: [], downspoutVisible: false, downspoutSizeInches: null,
                issue: '', subject, view: subject ? 'Close-up' : '', waterFraming: subject ? 'detail' : '',
                waterArea: '', waterEvidence: subject ? [subject === 'Baseboard' ? 'baseboard-present' : 'casing-present'] : []
            });
        });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#typeOpeningNote').tap();
        await page.locator('#openingText').fill('Water loss in the bathroom.');
        await page.locator('#openingFallback button').tap();
        await page.locator('#openCamera').tap();
        const take = async index => {
            await page.locator('#shutter:enabled').tap();
            await page.waitForFunction(i => {
                const record = InspectionStore.get();
                const photo = Object.values(record.photos)[i];
                return photo && record.notes['fieldPhotoReview:' + photo.revision];
            }, index);
        };
        const overview = 'Here is my bathroom overview.';
        const detail = 'Here is the baseboard.';
        await page.locator('#voice[data-recording]').waitFor();
        await page.evaluate(text => window.say(text), overview);
        // The next description follows the fourth shot. It must not reach
        // backwards into the three overview photos, even the ambiguous one.
        for (let i = 0; i < 4; i++) await take(i);
        await page.evaluate(text => window.say(text), detail);
        await page.locator('#voice').tap();
        await page.waitForFunction(detail => {
            const record = InspectionStore.get();
            const fourth = Object.values(record.photos)[3];
            return record.notes['fieldPhotoReview:' + fourth.revision]?.context?.includes(detail);
        }, detail);
        // A silent, unidentifiable shot in a fresh take keeps just the room.
        await page.locator('#voice:enabled:not([data-recording])').tap();
        await page.locator('#voice[data-recording]').waitFor();
        await take(4);
        await page.locator('#reviewButton').tap();
        assert.equal(frames.size, 5);
        const expected = [...Array(3).fill('Bathroom · Overview'), 'Bathroom · Baseboard', 'Bathroom'];
        const thumbnails = page.locator('#reviewThumbnails .review-thumbnail span');
        assert.deepEqual(await thumbnails.allTextContents(), expected);
        const reminders = page.locator('#reviewFollowups');
        assert.equal(await reminders.getByRole('button', { name: /room overview/i }).count(), 0);
        assert.equal(await reminders.getByRole('button', { name: /baseboard profile/i }).count(), 1);
        assert.equal(await reminders.getByRole('button', { name: /door casing profile/i }).count(), 1);
        const notes = await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .filter(note => note.fieldCaptureShot === 'water-bathroom').map(note => note.details));
        assert.deepEqual(notes, [overview, detail], 'sharing an overview label must not duplicate the note');
        await page.reload();
        await page.locator('#reviewButton').tap();
        assert.deepEqual(await thumbnails.allTextContents(), expected);
        await page.goto(base + '/inspection-review.html');
        assert.deepEqual(await page.locator('#reviewContent .review-photo h3').allTextContents(), expected);
        // Simulate older automatic results on the same record, then open the
        // report directly without an API key. The third label is an inspector edit.
        await page.evaluate(() => {
            localStorage.removeItem('chatgpt_api_key');
            const record = InspectionStore.get();
            const photos = Object.entries(record.photos);
            InspectionStore.labelGuidedPhotos(record.id, ['Baseboard', 'Door casing', '', 'Wall', 'Door casing']
                .map((guess, i) => ({ id: photos[i][0], revision: photos[i][1].revision,
                    label: guess ? 'Bathroom · ' + guess : 'Bathroom' })));
            InspectionStore.editPhotoLabel(record.id, photos[2][0], 'Bathroom · Doorway');
        });
        await page.reload();
        assert.deepEqual(await page.locator('#reviewContent .review-photo h3').allTextContents(),
            [expected[0], expected[1], 'Bathroom · Doorway', expected[3], expected[4]]);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
