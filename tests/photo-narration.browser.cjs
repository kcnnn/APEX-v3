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
            window.SpeechRecognition = class {
                start() {
                    this.onstart();
                    const results = [];
                    window.say = transcript => {
                        results.push(Object.assign([{ transcript }], { isFinal: true }));
                        this.onresult({ results });
                    };
                }
                stop() { this.onend(); }
            };
        });
        const requests = [];
        let verifiedDrawer = false;
        await page.route('https://api.openai.com/**', route => {
            if (!route.request().url().endsWith('/responses')) return route.fulfill({ json: { text: '' } });
            const reply = result => route.fulfill({ json: { output_text: JSON.stringify(result) } });
            const request = route.request().postDataJSON();
            const name = request.text?.format?.name;
            if (name === 'inspection_section_check') return reply({ signals: [] });
            if (name === 'water_overview_check') return reply({ subject: '', roomContext: false });
            if (name === 'water_drawer_check') {
                assert.deepEqual(request.input[0].content.map(part => part.type), ['input_image']);
                // The narrated shot's second look is unavailable. The prompted
                // shot then shows the open box despite a generic first review.
                if (!requests.some(input => input.capturePurpose === 'water-drawer')) return route.fulfill({ status: 503 });
                verifiedDrawer = true;
                return reply({ feature: 'box', clear: true });
            }
            if (name !== 'inspection_photo_check') return route.fulfill({ status: 503 });
            const input = JSON.parse(request.input[0].content[1].text);
            requests.push(input);
            // The first frames are ambiguous. Without a clear visual subject the
            // description at the shutter must distinguish each part of the walk.
            const prompted = input.capturePurpose === 'water-drawer';
            const drawer = prompted || /here's the drawer/i.test(input.inspectorNotes);
            return reply({
                issue: '', documentedDamage: [], downspoutVisible: false, downspoutSizeInches: null,
                subject: prompted ? 'Cabinet' : drawer ? 'Drawer construction' : '', view: drawer ? 'Close-up' : '',
                waterFraming: drawer ? 'detail' : '',
                waterArea: prompted ? 'Separate cabinet' : drawer ? 'Under-sink cabinet' : '',
                waterEvidence: []
            });
        });

        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#typeOpeningNote').tap();
        await page.locator('#openingText').fill('I am inspecting a water loss.');
        await page.locator('#openingFallback button').tap();
        await page.locator('#newCaptureSection').tap();
        await page.locator('#shutter:enabled').waitFor();

        // Advance just the clock used for speech and shutter timestamps. Network,
        // decoding, and device delays must not change which phrase a shot gets.
        await page.evaluate(() => {
            const start = performance.now();
            window.at = ms => { performance.now = () => start + ms; };
        });
        const say = (ms, text) => page.evaluate(([at, words]) => {
            window.at(at);
            window.say(words);
        }, [ms, text]);
        const shoot = async ms => {
            await page.evaluate(at => window.at(at), ms);
            await page.locator('#shutter').tap();
        };
        const words = ["I'm taking overview pictures of the bathroom now.", "Here's the vanity.",
            "Here's underneath the vanity.", "Here's the drawer."];
        await say(1000, words[0]);
        await page.locator('#cameraTarget').getByText('Bathroom', { exact: true }).waitFor();
        await shoot(1500);
        await shoot(3000);
        await say(5200, words[1]);
        await shoot(5700);
        await say(7800, words[2]);
        await shoot(8200);
        await say(10600, words[3]);
        await shoot(11000);
        await page.locator('#progressText').getByText('5 photos captured').waitFor();
        await page.locator('#closeCamera').tap();
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            const photos = Object.values(record.photos);
            return photos.every(photo => record.notes['fieldPhotoReview:' + photo.revision]) &&
                record.notes['fieldPhotoReview:' + photos[4].revision]?.context?.includes("Here's the drawer.");
        });
        const notes = await page.evaluate(() => Object.values(InspectionStore.get().observations)
            .filter(note => note.fieldCaptureShot === 'water-bathroom').map(note => note.details));
        assert.deepEqual(notes, words, 'one spoken overview must not duplicate the note for each photo');
        const drawerCaption = 'Bathroom · Vanity · Drawer construction';
        const expected = ['Bathroom · Overview', 'Bathroom · Overview', 'Bathroom · Vanity',
            'Bathroom · Vanity · Under sink', drawerCaption];
        // Naming the drawer does not establish visible construction. The
        // reminder should stay until a photo actually shows the drawer box.
        await page.locator('#fieldFollowups button').filter({ hasText: /drawer/i }).tap();
        await page.locator('#cameraTarget').filter({ hasText: /drawer/i }).waitFor();
        await shoot(14500);
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            const photo = Object.values(record.photos)[5];
            return photo && record.notes['fieldPhotoReview:' + photo.revision]?.waterEvidence?.includes('drawer');
        });
        assert.equal(requests.find(input => input.capturePurpose === 'water-drawer')?.provisionalLabel, drawerCaption);
        assert.ok(verifiedDrawer);
        await page.locator('#reviewButton').tap();
        const thumbnails = page.locator('#reviewThumbnails .review-thumbnail');
        assert.deepEqual(await thumbnails.locator('span').allTextContents(), [...expected, drawerCaption]);
        assert.equal(await page.locator('#reviewFollowups button').filter({ hasText: /drawer/i }).count(), 0);

        // A later background recheck must never undo an inspector correction.
        await thumbnails.last().tap();
        await page.locator('#photoDetail').fill('Vanity - Left drawer slide');
        await page.locator('#detailForm button').tap();
        await page.locator('#reviewPhotoDialog').getByRole('button', { name: 'Close' }).tap();
        const key = await page.evaluate(() => {
            const photo = Object.values(InspectionStore.get().photos).at(-1);
            const key = 'fieldPhotoReview:' + photo.revision;
            InspectionStore.note(key, { ...InspectionStore.get().notes[key], version: 0 });
            return key;
        });
        await page.reload();
        await page.locator('#reviewButton').tap();
        await page.waitForFunction(key => InspectionStore.get().notes[key]?.version > 0, key);
        assert.deepEqual(await thumbnails.locator('span').allTextContents(), [...expected, 'Bathroom · Vanity · Left drawer slide']);
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
