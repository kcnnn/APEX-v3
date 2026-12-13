const assert = require('node:assert/strict');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch(process.env.APEX_CHROMIUM
        ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 720 } });
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        const capture = base + '/inspection-capture.html';
        const stray = 'Šats? チャンネル登録をお願いいたします。';
        const finding = 'Bathroom overview. The vanity is 36 inches wide.';
        await page.addInitScript(() => {
            window.SpeechRecognition = class {
                start() {
                    this.onstart();
                    window.dictate = text => this.onresult({ results: [Object.assign([{ transcript: text }], { isFinal: true })] });
                }
                stop() { this.onend(); }
            };
        });
        await page.goto(capture);
        await page.evaluate(async ({ stray, finding }) => {
            const room = 'water-bathroom';
            InspectionStore.note('fieldCapture', { loss: 'water', active: room, activeSection: room, waterRoom: room });
            const field = { section: 'Miscellaneous', fieldCaptureShot: room, location: 'Bathroom', dictated: true };
            InspectionStore.saveObservation({ ...field, id: 'mixed', details: finding.replace(' The', ' 嗯 The') + '\n' + stray });
            InspectionStore.saveObservation({ ...field, id: 'noise', details: stray });
            InspectionStore.saveObservation({ ...field, id: 'typed', dictated: false, details: 'Typed label ' + stray });
            InspectionStore.note('fieldDraft', { dictated: true, details: 'Door casing. Šats? Tape visible.' });
            const id = await InspectionStore.saveFieldRecording(InspectionStore.get().id, {
                ...field, details: '', audioPreview: 'Šats? 嗯、はい。', cameraShots: [{ at: 100 }, { at: 2200 }]
            }, new Blob(['test clip'], { type: 'audio/webm' }));
            window.sessionStorage.setItem('clip', id);
            localStorage.setItem('chatgpt_api_key', 'sk-test');
        }, { stray, finding });
        await page.route('https://api.openai.com/v1/audio/transcriptions', route => route.fulfill({ json: {
            text: 'Damage in the kitchen.',
            segments: [{ start: 0.1, text: 'Damage in the kitchen.', no_speech_prob: 0.99, avg_logprob: -1.8 }]
        } }));
        await page.reload();
        await page.waitForFunction(() => InspectionStore.get().observations[sessionStorage.getItem('clip')].audioNeedsReview);
        const notes = await page.evaluate(() => InspectionStore.get().observations);
        assert.equal(notes.mixed.details, finding);
        assert.equal(notes.mixed.originalDictation, finding.replace(' The', ' 嗯 The') + '\n' + stray);
        assert.equal(notes.noise.details, '');
        assert.equal(notes.typed.details, 'Typed label ' + stray);
        assert.equal(await page.evaluate(() => InspectionStore.get().notes.fieldDraft.details), 'Door casing. Tape visible.');
        assert.equal(await page.evaluate(() => InspectionStore.get().observations[sessionStorage.getItem('clip')].audioPreview), '');
        assert.deepEqual(await page.locator('#savedFieldNotes p').allTextContents(), [finding, notes.typed.details]);

        await page.locator('#voice').click();
        const reading = 'The meter reads 12.5% under the sink.';
        await page.evaluate(text => window.dictate(text), reading + ' ' + stray);
        assert.ok((await page.locator('#voiceText').inputValue()).endsWith(reading));
        await page.locator('#voice').click();
        await page.locator('#savedFieldNotes').getByText(reading, { exact: true }).waitFor();
        await page.goto(base + '/inspection-review.html');
        const report = await page.locator('#reviewContent').innerText();
        assert.doesNotMatch(report, /嗯/);
        assert.ok(report.includes(finding) && report.includes(reading));
        assert.equal(report.split(stray).length, 2, 'only the deliberately typed phrase remains');
        assert.doesNotMatch(report.replace(stray, ''), /Šats/);
        assert.equal(await page.locator('#reviewContent .review-note').count(), 3);
        await page.locator('#claimNotesOpen').click();
        await page.locator('#claimNotesFormat').selectOption('detailed');
        const summary = await page.locator('#claimNotesText').inputValue();
        assert.match(summary, /3 saved inspector observations/);
        assert.doesNotMatch(summary, /嗯/);
        assert.equal(summary.split(stray).length, 2);
        assert.doesNotMatch(summary.replace(stray, ''), /Šats/);
        assert.doesNotMatch(summary, /Damage in the kitchen/);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
