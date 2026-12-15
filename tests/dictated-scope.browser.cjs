const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const mobileContext = require('./dictation-browser.cjs');

// Check both the live report and the standalone download, including the target
// of each evidence link. The original note contains all three subjects.
function readScope(html) {
    const doc = html ? new DOMParser().parseFromString(html, 'text/html') : document;
    return [...doc.querySelectorAll('#estimateRows .estimate-line')].map(line => {
        const link = line.querySelector('.review-evidence-links a');
        const photo = link && doc.getElementById(link.getAttribute('href').slice(1));
        return {
            title: line.querySelector('h3, h4')?.textContent,
            text: line.textContent,
            section: line.closest('.estimate-area')?.querySelector('h3')?.textContent,
            source: doc.getElementById(line.querySelector('.estimate-source a').hash.slice(1))?.textContent,
            area: photo?.closest('[data-capture-area]')?.dataset.captureArea,
            observation: photo?.querySelector('.review-note')?.textContent
        };
    });
}

(async () => {
    const browser = await mobileContext();
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => {
            window.SpeechRecognition = window.webkitSpeechRecognition = class {
                start() { window.speech = this; this.onstart(); }
                stop() { window.speech = undefined; this.onend(); }
            };
        });
        const say = async text => {
            await page.waitForFunction(() => window.speech);
            await page.evaluate(transcript => {
                const result = Object.assign([{ transcript }], { isFinal: true });
                window.speech.onresult({ resultIndex: 0, results: [result] });
            }, text);
        };
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-capture.html');
        await page.locator('#openingVoice').tap();
        await say('Water loss in the bathroom.');
        await page.locator('#openingVoice').tap();
        await page.locator('#openCamera').tap();
        const shutter = page.locator('#shutter:enabled');
        await shutter.waitFor();
        const words = "12 feet of drywall and six feet of baseboard that's three inches tall. Paint baseboards.";
        await say(words);
        assert.equal(await page.locator('#voiceText').inputValue(), words);
        await shutter.tap();
        await page.locator('#voice[data-recording]').tap();
        await page.waitForFunction(() => Object.values(InspectionStore.get().photos)[0]?.fieldCaptureNoteId);
        await page.locator('#reviewButton').tap();
        await page.getByRole('link', { name: 'Open inspection record' }).tap();
        await page.locator('#reviewContent .review-photo .review-note').waitFor();
        assert.equal(await page.locator('#reviewEstimate form, #estimateEditor').count(), 0);
        assert.match(await page.locator('#reviewSummaryBody').innerText(), /Paint baseboards/);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download report' }).tap()
        ]);
        const html = await readFile(await download.path(), 'utf8');
        for (const lines of [await page.evaluate(readScope), await page.evaluate(readScope, html)]) {
            assert.equal(lines.length, 3);
            assert.match(lines[0].title, /drywall/i);
            assert.match(lines[0].text, /(?:^|\D)12\s+LF/);
            assert.match(lines[1].title, /baseboard/i);
            assert.match(lines[1].text, /(?:^|\D)6\s+LF/);
            assert.match(lines[1].text, /(?:three|3)[ -]*(?:in|["″])/i);
            assert.match(lines[2].title, /paint.*baseboard/i);
            assert.match(lines[2].text, /(?:^|\D)6\s+LF/);
            for (const line of lines) {
                assert.equal(line.section, 'Bathroom');
                assert.ok(line.source.includes(words));
                assert.equal(line.area, 'water-bathroom');
                assert.ok(line.observation.includes(words));
            }
        }
        assert.deepEqual(errors, []);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
