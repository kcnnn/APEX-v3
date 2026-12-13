const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch(process.env.APEX_CHROMIUM
        ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 720 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        // Recreate a saved inspection from before plain casing labels triggered tape verification.
        const images = await page.evaluate(async () => {
            const { photoReviewImage } = await import('./inspection-risk-photo.js');
            const store = InspectionStore;
            const room = 'water-bathroom';
            store.note('fieldCapture', {
                loss: 'water', locationWorkflow: 'automatic', active: room, activeSection: room, waterRoom: room
            });
            const originals = {};
            for (const [id, color] of Object.entries({ overview: '#555', unreadable: '#777', measured: '#999', wall: '#aaa', edited: '#bbb' })) {
                const canvas = document.createElement('canvas');
                canvas.width = 540;
                canvas.height = 900;
                const context = canvas.getContext('2d');
                context.fillStyle = color;
                context.fillRect(0, 0, canvas.width, canvas.height);
                // A mark above and left of center must end up below and right.
                if (id === 'measured') {
                    context.fillStyle = 'black';
                    context.fillRect(100, 300, 80, 80);
                }
                const subject = id === 'overview' ? 'Overview' : id === 'wall' ? 'Wall' : 'Door casing';
                const saved = await store.recordPhoto('Miscellaneous', 'Bathroom', canvas.toDataURL(), {
                    id, fieldCaptureShot: room, guidedLabel: 'Bathroom · ' + subject
                });
                if (!saved) throw new Error('Could not save the fixture photo.');
                const photo = store.get().photos[id];
                store.note('fieldPhotoReview:' + photo.revision, {
                    version: 17, subjectId: room, issue: '', context: '', waterSubject: subject,
                    waterEvidence: id === 'overview' ? ['overview'] : [id === 'wall' ? 'wall-present' : 'casing-present'],
                    waterVerifiedTrim: []
                });
                originals[id] = await photoReviewImage(store, photo);
            }
            store.editPhotoLabel(store.get().id, 'edited', 'Bathroom · Pocket door trim');
            return originals;
        });
        await page.reload();
        const reminder = page.locator('#fieldFollowups button').filter({ hasText: /door casing/i });
        await reminder.waitFor();
        const calls = [];
        let detail;
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            const image = request.input[0].content.find(block => block.type === 'input_image')?.image_url;
            const id = Object.keys(images).find(key => images[key] === image);
            const name = request.text.format.name;
            if (image) calls.push([name, id]);
            if (name === 'water_trim_check' && id === 'measured') detail = request.input[0].content[1]?.image_url;
            const result = name === 'water_trim_check'
                ? { tool: 'tape', trim: 'casing', aligned: true, visibleMark: id === 'unreadable' ? '' : '2 1/4"' }
                : name === 'water_overview_check' ? { subject: 'Door casing', roomContext: false }
                : { issue: '', subject: 'Door casing', view: 'Close-up', waterFraming: 'detail',
                    waterEvidence: ['casing-present'], waterArea: '', documentedDamage: [] };
            return route.fulfill({ json: { output_text: JSON.stringify(result) } });
        });
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        await page.reload();
        await page.waitForFunction(() => {
            const record = InspectionStore.get();
            return ['measured', 'unreadable', 'wall', 'edited'].every(id =>
                record.notes['fieldPhotoReview:' + record.photos[id].revision]?.waterTrimChecked);
        });
        assert.ok(calls.some(([name, id]) => name === 'water_trim_check' && id === 'measured'));
        assert.ok(calls.some(([name, id]) => name === 'water_trim_check' && id === 'unreadable'));
        assert.ok(!calls.some(([, id]) => id === 'overview'), 'an unrelated overview must not be uploaded again');
        assert.equal(await reminder.count(), 0);
        assert.ok(detail);
        assert.ok(await page.evaluate(async data => {
            const image = new Image();
            image.src = data;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            return canvas.height < 900 && context.getImageData(canvas.width / 2 + 130, canvas.height / 2 + 110, 1, 1).data[0] < 10;
        }, detail), 'the second image should show a centered crop rotated 180 degrees');

        calls.length = 0;
        await page.reload({ waitUntil: 'networkidle' });
        await page.locator('#reviewButton').click();
        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Bathroom · Door casing measurement' }).first().waitFor();
        assert.deepEqual(calls, [], 'an inconclusive tape check must not cause another upload on every open');
        const saved = await page.evaluate(() => InspectionStore.get());
        const check = id => saved.notes['fieldPhotoReview:' + saved.photos[id].revision];
        assert.deepEqual(check('measured').waterVerifiedTrim, ['casing']);
        assert.deepEqual(check('unreadable').waterVerifiedTrim, []);
        assert.equal(saved.photos.measured.guidedLabel, 'Bathroom · Door casing measurement');
        assert.equal(saved.photos.wall.guidedLabel, 'Bathroom · Door casing measurement');
        assert.deepEqual(check('wall').waterVerifiedTrim, ['casing']);
        assert.equal(saved.photos.unreadable.guidedLabel, 'Bathroom');
        assert.equal(saved.photos.edited.guidedLabel, 'Bathroom · Pocket door trim');
        assert.equal(await page.locator('#reviewFollowups button').filter({ hasText: /door casing/i }).count(), 0);
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
