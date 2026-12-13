const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            window.mockTranscript = 'I’m here to look at the roof.';
            window.SpeechRecognition = class {
                start() { this.onstart(); this.onaudiostart(); }
                stop() {
                    this.onresult({ resultIndex: 0, results: [
                        Object.assign([{ transcript: window.mockTranscript }], { isFinal: true })
                    ] });
                    this.onend();
                }
            };
        });
        let aiChecks = 0;
        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            if (request.text?.format?.name === 'inspection_section_check') {
                return route.fulfill({ json: { output_text: JSON.stringify({ signals: [] }) } });
            }
            if (request.instructions.startsWith('Look only for an identifiable downspout')) {
                return route.fulfill({ json: { output_text: '{"downspoutVisible":false,"evidence":""}' } });
            }
            aiChecks++;
            assert.deepEqual(request.text.format.schema.properties.issue.enum, ['', 'Photo appears blurry']);
            assert.doesNotMatch(request.instructions, /Photo may show a different subject/i);
            // Older responses should still be useful for labeling, without raising a warning.
            const text = JSON.stringify(aiChecks === 1
                ? { issue: 'Photo may show a different subject', subject: 'Window', view: 'Detail' }
                : { issue: 'Photo appears blurry' });
            return route.fulfill({ json: { output: [{ content: [{ type: 'output_text', text }] }] } });
        });
        const url = (process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/inspection-capture.html';
        await page.goto(url);
        assert.equal(await page.getByRole('combobox').count(), 0);
        const dictate = async name => {
            await page.getByRole('button', { name: 'Start ' + name, exact: true }).tap();
            await page.getByText('Mic on · Waiting for words', { exact: true }).waitFor();
            await page.getByRole('button', { name: 'Stop ' + name, exact: true }).tap();
        };
        await dictate('dictation');
        await page.getByText('Add a cause of loss to continue.').waitFor();
        await page.reload();
        await page.getByText('Add a cause of loss to continue.').waitFor();
        assert.equal(await page.locator('#openingText').inputValue(), 'I’m here to look at the roof.');
        await page.evaluate(() => { window.mockTranscript = 'The reported loss is hail, not wind.'; });
        await dictate('dictation');
        await page.getByRole('button', { name: 'Open camera' }).waitFor();
        assert.equal(await page.getByText('Hail capture', { exact: true }).count(), 0);
        const opening = await page.evaluate(() => InspectionStore.get().observations['field-capture-opening']);
        assert.equal(opening.reportedLossType, 'Hail');
        assert.equal(opening.details, 'I’m here to look at the roof.\nThe reported loss is hail, not wind.');
        await page.locator('#progressText').getByText('0 photos captured').waitFor();
        assert.equal(await page.locator('#cameraTarget').textContent(), '');
        await page.evaluate(() => {
            const previous = InspectionStore.get().notes.fieldCapture;
            InspectionStore.note('fieldCapture', { ...previous, active: 'risk', ai: false });
            localStorage.setItem('apex_field_capture_preferences_v1', '{"ai":false,"aiVoice":false}');
        });
        await page.reload();
        await page.getByRole('button', { name: 'Open camera' }).click();
        assert.equal(await page.locator('#cameraTarget').textContent(), '');
        const shutter = page.getByRole('button', { name: 'Take photo', exact: true });
        await shutter.waitFor();
        assert.ok(await page.locator('#photoLocations').isHidden());
        await page.locator('#closeCamera').click();
        await page.locator('#photoLocations > summary').click();
        await page.locator('#subjects summary').getByText('Elevations', { exact: true }).click();
        await page.getByRole('button', { name: 'Front elevation' }).click();
        await shutter.click();
        await page.locator('#progressText').getByText('1 photo captured').waitFor();
        await page.locator('#cameraTarget').getByText('Elevation · Front').waitFor();
        await shutter.click();
        await page.locator('#progressText').getByText('2 photos captured').waitFor();
        assert.equal(await page.evaluate(() => InspectionStore.get().notes.fieldCapture.taps), undefined);
        await page.evaluate(() => { window.mockTranscript = ''; });
        await page.getByRole('button', { name: 'Stop voice note', exact: true }).tap();
        await page.evaluate(() => { window.mockTranscript = 'North slope, eight hits per square'; });
        await dictate('voice note');
        await page.getByText('Voice note saved.').waitFor();
        const note = await page.evaluate(() => Object.values(InspectionStore.get().observations).find(note => note.hitsPerSquare === 8));
        assert.equal(note.location, 'North slope');
        assert.equal(note.hitsPerSquare, 8);
        assert.equal(await page.getByRole('checkbox', { name: /label and check field photos/ }).count(), 0);
        await page.getByRole('button', { name: 'Review', exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll('#exceptions li').length === 1);
        await page.locator('#reviewThumbnails').getByRole('button', { name: 'Elevation · Front · Window' }).waitFor();
        assert.equal(await page.getByText(/different subject/i).count(), 0);
        assert.equal(await page.locator('#reviewThumbnails img').count(), 2);
        await page.locator('#reviewNoteList').getByText(/eight hits per square/i).waitFor();
        assert.equal(await page.getByText(/taps beyond the shutter/).count(), 0);
        assert.equal(await page.getByText('Required shot missing').count(), 0);
        assert.equal(aiChecks, 2);
        await page.getByRole('button', { name: /Elevation · Front · Photo 2 Photo appears blurry/ }).click();
        await page.locator('#reviewPhotoDialog[open]').waitFor();
        assert.equal(await page.locator('#reviewPhotoNumber').innerText(), 'Photo 2');
        assert.equal(await page.locator('#reviewPhotoIssue').innerText(), 'Photo appears blurry');
        await page.getByRole('button', { name: 'Retake', exact: true }).tap();
        await shutter.click();
        await page.getByRole('heading', { name: 'Field review' }).waitFor();
        await page.waitForFunction(() => document.querySelectorAll('#reviewThumbnails img').length === 3);
        const photos = await page.evaluate(() => Object.entries(InspectionStore.get().photos));
        assert.deepEqual(photos.map(([, photo]) => photo.label), ['Elevation · Front', 'Elevation · Front', 'Elevation · Front']);
        assert.equal(photos[2][1].fieldCaptureRetakeOf, photos[1][0]);
        assert.equal(await page.getByRole('button', { name: /Elevation · Front · Photo 2/ }).count(), 0);
        await page.getByRole('button', { name: 'Back to capture' }).click();
        await page.getByRole('button', { name: 'Right elevation' }).click();
        await page.locator('#cameraTarget').getByText('Elevation · Right').waitFor();
        await shutter.click();
        await page.locator('#progressText').getByText('4 photos captured').waitFor();
        await page.goto(url + '?review=1');
        await page.waitForFunction(() => document.querySelectorAll('#reviewThumbnails img').length === 4);
        assert.deepEqual(errors, []);
        console.log('Field capture, repeated photos, voice notes, thumbnails and exception review passed.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
