const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const mobileContext = require('./dictation-browser.cjs');

const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
const caption = 'Roof - Eave';

async function inspect(loss, words) {
    const context = await mobileContext();
    try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            window.MediaRecorder = undefined;
            window.SpeechRecognition = class {
                start() {
                    this.onstart();
                    window.say = transcript => this.onresult({ results: [Object.assign([{ transcript }], { isFinal: true })] });
                }
                stop() { this.onend(); }
            };
        });
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#typeOpeningNote').tap();
        await page.locator('#openingText').fill('I am inspecting reported ' + loss + ' damage.');
        await page.locator('#openingFallback button').tap();

        // The first frame predates the section name. Both frames belong together.
        await page.locator('#newCaptureSection').tap();
        const shutter = page.locator('#shutter:enabled');
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).waitFor();
        await shutter.tap();
        if (loss === 'wind') {
            // A recognizer can finish the first part of "roof edge" on its own.
            await page.evaluate(() => window.say('I am at the roof.'));
            await page.waitForTimeout(350);
            assert.ok(await page.locator('#nameCaptureSection').isVisible());
        }
        await page.evaluate(text => window.say(text), words);
        await page.locator('#cameraTarget').getByText(caption, { exact: true }).waitFor();
        await shutter.tap();
        await page.locator('#closeCamera').tap();
        await page.waitForFunction(() => {
            const { observations, photos } = InspectionStore.get();
            return Object.values(photos).filter(p => p.storageStatus === 'saved').length === 2 &&
                Object.values(observations).some(n => n.dictated && n.fieldCaptureShot === 'roof-eaves');
        });
        if (loss === 'wind') {
            await page.evaluate(() => InspectionStore.recordPhoto('Roof overview', 'Roof · Overview',
                document.createElement('canvas').toDataURL('image/jpeg'), { id: 'generic', fieldCaptureShot: 'roof' }));
        }
        const gallery = page.locator('#reviewThumbnails');
        await page.locator('#reviewButton').tap();
        const expected = [caption, caption];
        if (loss === 'wind') {
            await gallery.getByRole('button', { name: 'Roof · Overview', exact: true }).tap();
            await page.locator('#reviewPhotoLocation').selectOption({ label: caption });
            assert.equal(await page.locator('#reviewPhotoTitle').textContent(), caption);
            await page.locator('#reviewPhotoDialog').getByRole('button', { name: 'Close', exact: true }).tap();
            expected.push(caption);
        }
        assert.deepEqual(await gallery.locator('.review-thumbnail span').allTextContents(), expected);

        // Enable image checks only after capture so both results arrive after naming.
        const views = [{ subject: '', view: 'Overview' }, { subject: 'Shingle', view: 'Close-up' }];
        let calls = 0;
        await page.route('https://api.openai.com/v1/responses', route => {
            const name = route.request().postDataJSON().text.format.name;
            const result = name === 'inspection_photo_check'
                ? { ...views[calls++ % 2], issue: '', documentedDamage: [] } : { signals: [] };
            return route.fulfill({ json: { output_text: JSON.stringify(result) } });
        });
        await page.evaluate(() => localStorage.setItem('chatgpt_api_key', 'sk-test'));
        await page.reload();
        await page.waitForFunction(() => {
            const { photos, notes } = InspectionStore.get();
            return Object.values(photos).every(photo => {
                const check = notes['fieldPhotoReview:' + photo.revision];
                return check?.subjectId === 'roof-eaves' && !check.failed;
            });
        });
        assert.ok(calls >= expected.length);
        assert.equal(await page.locator('#sectionPicker').inputValue(), 'roof-eaves');
        await page.goto(base + '/inspection-review.html');
        const area = page.locator('[data-section="Roof edge"] [data-capture-area="roof-eaves"]');
        assert.equal(await area.locator(':scope > h3').textContent(), caption);
        assert.deepEqual(await area.locator('.review-photo h3').allTextContents(), expected);
        const zipReady = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download photos ZIP' }).tap();
        const archive = await (await zipReady).path();
        const zipNames = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n');
        assert.deepEqual(zipNames.map(name => name.replace(/\.\w+$/, '')),
            expected.map((label, index) => index ? label + ' (' + (index + 1) + ')' : label));
        assert.deepEqual(errors, []);
    } finally {
        await context.close();
    }
}

(async () => {
    await inspect('hail', 'This is the roof eave. Overview of the shingle and underlayment.');
    await inspect('wind', 'I am at the roof. Edge. Close-up of the drip edge and fascia.');
})().catch(error => { console.error(error); process.exitCode = 1; });
