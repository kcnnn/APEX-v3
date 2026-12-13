const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

(async () => {
    const context = await mobileContext();
    try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        // Both rooms already have drawer captions, but neither old review verified construction.
        const images = await page.evaluate(async () => {
            const { photoReviewImage } = await import('./inspection-risk-photo.js');
            const store = InspectionStore;
            store.note('fieldCapture', {
                loss: 'water', locationWorkflow: 'automatic', active: 'water-bathroom',
                activeSection: 'water-bathroom', waterRoom: 'water-bathroom'
            });
            const originals = {};
            for (const [id, room, label, color] of [
                ['overview', 'water-bathroom', 'Bathroom · Overview', '#555'],
                ['vanity', 'water-bathroom', 'Bathroom · Vanity · Drawer construction', '#777'],
                ['cabinet', 'water-kitchen', 'Kitchen · Cabinet · Drawer construction', '#999']
            ]) {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                const saved = await store.recordPhoto('Miscellaneous', label.split(' · ')[0], canvas.toDataURL(), {
                    id, fieldCaptureShot: room, guidedLabel: label
                });
                if (!saved) throw new Error('Could not save fixture ' + id);
                const photo = store.get().photos[id];
                store.note('fieldPhotoReview:' + photo.revision, {
                    version: 17, subjectId: room, issue: '', context: '', waterTrimChecked: true,
                    waterSubject: id === 'overview' ? 'Overview' : 'Drawer construction',
                    waterEvidence: id === 'overview' ? ['overview', 'cabinet-present'] : ['cabinet-present']
                });
                originals[id] = await photoReviewImage(store, photo);
            }
            return originals;
        });
        const drawers = page.locator('#reviewFollowups button').filter({ hasText: /drawer/i });
        const review = async () => {
            await page.reload({ waitUntil: 'networkidle' });
            await page.locator('#reviewButton').tap();
            await page.locator('#reviewThumbnails').getByRole('button', { name: 'Bathroom · Overview' }).waitFor();
        };
        await review();
        assert.equal(await drawers.count(), 2, 'a caption alone is not evidence');

        const calls = [];
        let unavailable = false;
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            const name = request.text.format.name;
            const frames = request.input[0].content.filter(block => block.type === 'input_image');
            const id = Object.keys(images).find(key => images[key] === frames[0]?.image_url);
            if (frames.length) calls.push([name, id, frames.length]);
            if (unavailable && frames.length) return route.fulfill({ status: 503 });
            const result = name === 'water_drawer_check'
                ? { feature: id === 'vanity' ? 'slide' : 'none', clear: id === 'vanity' }
                : name === 'inspection_section_check' ? { signals: [] }
                : { issue: '', view: 'Close-up', subject: 'Drawer construction', waterArea: '',
                    waterFraming: 'detail', waterEvidence: ['cabinet-present'], documentedDamage: [] };
            return route.fulfill({ json: { output_text: JSON.stringify(result) } });
        });
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        await review();
        assert.deepEqual(calls.sort(), [
            ['water_drawer_check', 'cabinet', 1], ['water_drawer_check', 'vanity', 1]
        ], 'recheck only the two drawer candidates, once each');
        assert.equal(await drawers.count(), 1);
        assert.match(await drawers.innerText(), /Kitchen/);

        // A late transcript can force another general review of the same image.
        // That review omits the drawer tag. It must not undo the earlier visual check.
        calls.length = 0;
        await page.evaluate(() => {
            const record = InspectionStore.get();
            const key = 'fieldPhotoReview:' + record.photos.vanity.revision;
            InspectionStore.note(key, { ...record.notes[key], context: 'Earlier transcript' });
        });
        await review();
        assert.deepEqual(calls, [['inspection_photo_check', 'vanity', 1]],
            'preserve positive and negative drawer checks across reloads');
        assert.equal(await drawers.count(), 1);
        assert.match(await drawers.innerText(), /Kitchen/);

        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Kitchen · Cabinet · Drawer construction' }).tap();
        await page.getByLabel('Confirm what this photo shows').selectOption('drawer');
        await page.getByRole('button', { name: 'Confirm evidence' }).tap();
        await page.locator('#reviewPhotoDialog').getByRole('button', { name: 'Close', exact: true }).tap();
        assert.equal(await drawers.count(), 0);
        calls.length = 0;
        await review();
        assert.equal(await drawers.count(), 0);
        assert.deepEqual(calls, []);
        const record = await page.evaluate(() => InspectionStore.get());
        assert.ok(record.notes['fieldPhotoReview:' + record.photos.vanity.revision].waterEvidence.includes('drawer'));
        assert.deepEqual(record.notes['waterEvidenceConfirmed:' + record.photos.cabinet.revision],
            { room: 'water-kitchen', keys: ['drawer'] });

        // A failed general recheck must leave the last good drawer evidence
        // usable. Removing its source photo, however, should reopen the task.
        unavailable = true;
        await page.evaluate(() => {
            const record = InspectionStore.get();
            const key = 'fieldPhotoReview:' + record.photos.vanity.revision;
            InspectionStore.note(key, { ...record.notes[key], context: 'Check again' });
        });
        await review();
        assert.ok(calls.some(([name, id]) => name === 'inspection_photo_check' && id === 'vanity'));
        assert.equal(await drawers.count(), 0);
        await page.evaluate(() => InspectionStore.deleteReviewItem('photos', 'vanity'));
        await review();
        assert.equal(await drawers.count(), 1);
        assert.match(await drawers.innerText(), /Bathroom/);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
