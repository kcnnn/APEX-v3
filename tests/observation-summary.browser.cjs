const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const mobileContext = require('./dictation-browser.cjs');

function checkSummary(text) {
    assert.match(text, /bathroom/i);
    assert.match(text, /reported[^.]*water loss/i);
    assert.match(text, /staining[^.]*sink/i);
    assert.match(text, /no visible damage[^.]*tile/i);
    assert.match(text, /18\.5%/);
    assert.match(text, /supply line[^.]*leak/i);
    assert.match(text, /heat damage[^.]*outlet/i);
    assert.equal(text.match(/\bheat\b/gi)?.length, 1, 'only documented heat damage belongs in the summary');
    assert.doesNotMatch(text, /got got|overview photos|taking pictures|this is the bathroom|here is the vanity/i);
}

(async () => {
    const browser = await mobileContext();
    try {
        const page = await browser.newPage();
        const base = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(base + '/inspection-review.html');
        const observations = () => page.evaluate(() => InspectionStore.get().observations);
        const summary = page.locator('#reviewSummaryBody');
        await page.context().setOffline(true);
        await page.evaluate(() => InspectionStore.saveObservation({
            section: 'Miscellaneous', dictated: true, fieldCaptureShot: 'hallway', location: 'Hallway',
            details: 'Here is the hallway. Overview photos. Got got. Heat.'
        }));
        assert.ok(await page.locator('#reviewObservationSummary').isHidden());
        await page.evaluate(() => {
            const note = { section: 'Miscellaneous', dictated: true };
            InspectionStore.saveObservation({ ...note, id: 'field-capture-opening', location: 'Inspection opening',
                reportedLossType: 'Water', details: 'The insured reported a water loss in the bathroom.' });
            const bathroom = { ...note, fieldCaptureShot: 'water-bathroom', location: 'Bathroom' };
            for (const details of [
                'This is the bathroom.', 'Got got.', 'Heat.',
                'I am taking bathroom overview photos. I observed water staining under the sink. Got got. Heat.',
                'Here is the vanity. No visible damage to the tile. The moisture meter read 18.5% at the baseboard.',
                'The supply line is leaking.', 'I observed heat damage to the outlet cover.'
            ]) InspectionStore.saveObservation({ ...bathroom, details });
        });
        const originals = await observations();
        checkSummary(await summary.innerText());
        assert.doesNotMatch(await summary.innerText(), /Hallway/);
        await page.context().setOffline(false);

        // Even a fluent first-person response must be supported by its own source.
        let attemptedRewrite = false;
        let summaryInput;
        await page.route('https://api.openai.com/v1/responses', route => {
            const entries = JSON.parse(route.request().postDataJSON().input[0].content);
            summaryInput = entries.map(entry => entry.details).join(' ');
            const items = entries.map(({ id, details }) => {
                if (/supply line/i.test(details)) {
                    attemptedRewrite = true;
                    return { id, text: 'I noted the presence of heat.' };
                }
                return { id, text: details };
            });
            return route.fulfill({ json: { status: 'completed', output: [{ type: 'message', role: 'assistant',
                content: [{ type: 'output_text', text: JSON.stringify({ items }) }] }] } });
        });
        await page.evaluate(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            localStorage.setItem('apex-guided-openai', 'enabled');
        });
        await page.reload();
        await page.evaluate(() => window.refreshReportSummary());
        assert.ok(attemptedRewrite);
        checkSummary(summaryInput);
        checkSummary(await summary.innerText());

        // A matching cache signature is insufficient when the cached wording is bad.
        await page.evaluate(() => {
            localStorage.removeItem('chatgpt_api_key');
            const cached = InspectionStore.get().notes.reportObservationSummary;
            InspectionStore.note('reportObservationSummary', {
                ...cached, sentences: cached.sentences.map(text => text + ' I recorded “got got”.')
            });
        });
        await page.reload();
        checkSummary(await summary.innerText());
        const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#reviewDownloadReport').click()]);
        const html = await readFile(await download.path(), 'utf8');
        checkSummary(await page.evaluate(html => {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            return [...doc.querySelector('#reviewSummaryBody').children].map(el => el.textContent).join('\n');
        }, html));
        assert.deepEqual(await observations(), originals);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
