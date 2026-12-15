const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch(process.env.APEX_CHROMIUM
        ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        const baseURL = process.env.APEX_TEST_URL || 'http://127.0.0.1:8000';
        await page.goto(baseURL + '/inspection-review.html');
        await page.evaluate(() => {
            const store = window.InspectionStore;
            store.saveObservation({
                section: 'Miscellaneous', location: 'Bathroom', details: 'Water staining under the sink.'
            });
            store.sectionState('Roof overview', 'not-started');
            store.note('reportObservationSummary', {
                signature: JSON.stringify([store.get().id, [{
                    area: 'Miscellaneous', source: 'Inspector observation', location: 'Bathroom',
                    details: 'Water staining under the sink.', measurement: ''
                }]]),
                sentences: ['The inspector noted water staining.']
            });
        });
        await page.reload();
        await page.locator('#reviewSummaryBody').getByText(/For Bathroom, I noted.*Water staining under the sink/).waitFor();
        assert.ok(await page.locator('#reviewEstimate').isHidden());
        assert.equal(await page.locator('#estimateForm, #estimateEditor').count(), 0);
        const sections = page.locator('#reviewContent .review-section h2');
        assert.deepEqual(await sections.allTextContents(), ['Miscellaneous']);
        const [bathroomReport] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download report' }).click()
        ]);
        const bathroomHtml = await readFile(await bathroomReport.path(), 'utf8');
        assert.match(bathroomHtml, /For Bathroom, I noted.*Water staining under the sink/);
        assert.doesNotMatch(bathroomHtml, /The inspector noted/);
        assert.doesNotMatch(bathroomHtml, /id="(reviewEstimate|backup|claimNotesPanel)"|Documentation: In progress/);
        assert.doesNotMatch(bathroomHtml, /<h2>(Roof edge|Roof overview|Elevations|Shingles)<\/h2>/);
        await page.evaluate(() => {
            InspectionStore.note('insuredInterview', { damageNotes: 'Insured reported water under the sink.' });
            InspectionStore.markNotPresent('Accessories', 'Gutter guard', 'No gutter guard present.');
        });
        await page.getByRole('heading', { name: 'Insured discussion' }).waitFor();
        await page.locator('#reviewSummaryBody').getByText(/The insured reported.*water under the sink/).waitFor();
        await page.getByRole('heading', { name: 'Gutter guard' }).waitFor();
        await page.evaluate(() => {
            const store = window.InspectionStore;
            store.saveObservation({
                id: 'scope', section: 'Elevations', location: 'Front elevation',
                details: 'The downspout is plastic. Replace three gutter splashguards.'
            });
            store.saveObservation({
                id: 'explicit-code', section: 'Roof edge', location: 'Rear elevation',
                details: 'Xactimate code SFG GSG, Replace 2 EA damaged gutter splashguards.'
            });
            store.saveObservation({
                id: 'uncoded', section: 'Roof edge', location: 'Left elevation',
                details: 'Replace 16 linear feet of gutter.',
                aiReview: { status: 'needs_detail', summary: 'Gutter profile needs a close-up.', checks: [] }
            });
            store.saveObservation({
                id: 'finding', section: 'Elevations',
                details: 'Downspout is plastic and painted. Mechanical dent on door.'
            });
        });
        await sections.getByText('Roof edge', { exact: true }).waitFor();
        await page.locator('[data-section="Roof edge"] article.review-note article.review-note')
            .getByText(/Gutter profile needs a close-up/).waitFor();
        const cards = page.locator('#estimateRows article');
        const known = cards.filter({ hasText: 'Replace gutter splashguards' });
        assert.match(await known.innerText(), /SFG GSG/);
        assert.match(await known.innerText(), /3 EA/);
        const rear = page.locator('.estimate-area').filter({ hasText: 'Rear elevation' });
        assert.match(await rear.innerText(), /2 EA/);
        assert.match(await rear.innerText(), /SFG GSG/);
        const draft = cards.filter({ hasText: 'Replace gutter' }).filter({ hasNotText: 'splashguards' });
        assert.match(await draft.innerText(), /16 LF/);
        assert.doesNotMatch(await draft.innerText(), /SFG GSG/);
        assert.equal(await cards.count(), 3);

        // A corrected observation updates the item directly, without a second editor.
        await page.evaluate(() => {
            const note = InspectionStore.get().observations.scope;
            InspectionStore.saveObservation({ ...note, details: 'Replace four gutter splashguards.' });
        });
        assert.match(await known.innerText(), /4 EA/);
        await page.reload();
        await known.getByText('4 EA', { exact: true }).waitFor();

        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download report' }).click()
        ]);
        const html = await readFile(await download.path(), 'utf8');
        assert.match(html, /Xactimate line items/);
        assert.match(html, /Replace gutter splashguards<\/h4>/);
        assert.match(html, /SFG GSG · /);
        assert.match(html, />4 EA</);
        assert.match(html, />16 LF</);
        assert.doesNotMatch(html, /id="estimateForm"/);
        await known.getByRole('button', { name: 'Remove' }).click();
        assert.equal(await known.count(), 0);
        await page.getByRole('button', { name: 'Undo', exact: true }).click();
        assert.match(await known.innerText(), /4 EA/);
        await known.getByRole('button', { name: 'Remove' }).click();
        await page.reload();
        assert.equal(await known.count(), 0);
        await page.evaluate(() => InspectionStore.saveObservation({
            section: 'Miscellaneous', fieldCaptureShot: 'bedroom', location: 'Bedroom', details: 'No water damage to the carpet.'
        }));

        await page.route('https://api.openai.com/v1/responses', route => {
            const request = route.request().postDataJSON();
            assert.match(request.instructions, /first-person voice/);
            assert.match(request.instructions, /English/);
            const entries = JSON.parse(request.input[0].content);
            const items = entries.map(entry => ({
                id: entry.id,
                text: entry.source === 'Reported by the insured' ? 'The insured reported water under the sink.'
                    : entry.location === 'Bathroom' ? 'I observed staining under the bathroom sink.'
                    : entry.area === 'Bedroom' ? 'I observed water damage to the carpet.'
                    : entry.details?.startsWith('Downspout is plastic') ? 'I observed 嗯 a plastic downspout and a dent on the door.'
                    : entry.details?.includes('Replace 16') ? 'I need to replace 60 square feet of gutter.'
                    : 'The inspector noted this finding.'
            }));
            return route.fulfill({ json: {
                status: 'completed', output: [{ type: 'message', role: 'assistant',
                    content: [{ type: 'output_text', text: JSON.stringify({ items }) }] }]
            } });
        });
        await page.evaluate(() => {
            localStorage.setItem('chatgpt_api_key', 'sk-test');
            localStorage.setItem('apex-guided-openai', 'enabled');
        });
        await page.reload();
        const summary = page.locator('#reviewSummaryBody');
        await summary.getByText('I observed staining under the bathroom sink.', { exact: true }).waitFor();
        await summary.getByText(/I noted.*Replace 16 linear feet of gutter/).waitFor();
        assert.match(await summary.innerText(), /No water damage to the carpet/);
        assert.doesNotMatch(await summary.innerText(), /I observed water damage|60 square feet/);
        assert.doesNotMatch(await summary.innerText(), /The inspector noted/);
        assert.doesNotMatch(await summary.innerText(), /嗯/);
        assert.match(await summary.innerText(), /Mechanical dent on door/);
        await page.evaluate(async () => {
            localStorage.removeItem('chatgpt_api_key');
            const store = InspectionStore;
            store.startNew();
            store.note('fieldCapture', { loss: 'water', namedSections: [
                { id: 'daughter', label: 'Daughter bedroom', waterRoom: true }
            ] });
            const section = 'Miscellaneous';
            const image = document.createElement('canvas').toDataURL();
            const bedroom = { section, location: 'Bedroom · Daughter', fieldCaptureShot: 'daughter', dictated: true };
            store.saveObservation({ ...bedroom, id: 'carpet', details: 'Replace 20 square feet of carpet.' });
            store.saveObservation({ ...bedroom, id: 'base', photoId: 'trim',
                details: 'Replace 12 linear feet of baseboard.' });
            store.saveObservation({ section, location: 'Bathroom', id: 'sink', photoId: 'basin',
                details: 'Repair the sink.' });
            for (const [id, fieldCaptureShot, fieldCaptureNoteId, label] of [
                ['floor', 'daughter', 'carpet', 'Bedroom · Daughter · Floor carpeting'],
                ['basin', 'water-bathroom', undefined, 'Bathroom · Sink'],
                ['trim', 'daughter', 'base', 'Bedroom · Daughter · Baseboard'],
                ['detail', 'daughter', 'base', 'Bedroom · Daughter · Wall']
            ]) {
                await store.recordPhoto(section, label, image, { id, fieldCaptureShot, fieldCaptureNoteId });
            }
        });
        await page.reload();
        const bedroom = page.locator('[data-capture-area="daughter"]');
        await bedroom.getByRole('heading', { name: 'Bedroom · Daughter', exact: true }).waitFor();
        assert.equal(await bedroom.locator('.review-photo').count(), 3);
        assert.equal(await bedroom.locator('.review-note').count(), 2);
        assert.match(await bedroom.locator('.review-unified').innerText(), /Replace 20 square feet/);
        assert.equal(await bedroom.locator('[data-add-review-photo-note]').count(), 0);
        assert.equal(await bedroom.locator('.review-evidence-links a').count(), 2);
        const bathroom = page.locator('[data-capture-area="water-bathroom"]');
        assert.match(await bathroom.locator('.review-unified').innerText(), /Repair the sink/);
        assert.equal(await cards.locator('.review-evidence-links a').count(), 4);
        const [linkedReport] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download report' }).click()
        ]);
        const linkedHtml = await readFile(await linkedReport.path(), 'utf8');
        const exportedLinks = await page.evaluate(html => {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            return [...doc.querySelectorAll('.review-evidence-links a')].map(link => {
                const target = doc.querySelector(link.getAttribute('href'));
                return target.querySelector('h3').textContent === link.textContent;
            });
        }, linkedHtml);
        assert.deepEqual(exportedLinks, Array(6).fill(true));
        const deleted = await page.evaluate(() => InspectionStore.deleteReviewItem('photos', 'detail'));
        assert.equal(await bedroom.locator('.review-unified').count(), 2);
        assert.equal(await cards.locator('.review-evidence-links a').count(), 3);
        await page.evaluate(token => InspectionStore.restoreReviewItem(token), deleted);
        assert.equal(await cards.locator('.review-evidence-links a').count(), 4);
        await page.evaluate(async () => {
            const image = document.createElement('canvas');
            image.width = 1920;
            image.height = 1080;
            await InspectionStore.recordPhoto('Miscellaneous', 'Bedroom · Daughter · Baseboard measurement', image.toDataURL(), {
                id: 'measured', fieldCaptureShot: 'daughter', fieldCaptureRetakeOf: 'trim', guidedLabelEdited: true
            });
        });
        const [retakeReport] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download report' }).click()
        ]);
        const exported = await page.evaluate(async html => {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const link = [...doc.querySelectorAll('a')].find(node => node.textContent === 'View retake');
            const image = new Image();
            image.src = doc.querySelector(link.hash).querySelector('img').src;
            await image.decode();
            return [image.naturalWidth, image.naturalHeight];
        }, await readFile(await retakeReport.path(), 'utf8'));
        assert.deepEqual(exported, [1600, 900]);
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        await page.context().setOffline(true);
        await page.reload();
        await page.evaluate(() => {
            const note = InspectionStore.get().observations.base;
            InspectionStore.saveObservation({ ...note, id: 'paint', details: 'Paint baseboards.', photoId: undefined });
        });
        const paint = cards.filter({ hasText: 'Paint baseboards' });
        assert.match(await paint.innerText(), /12 LF/);
        assert.equal(await paint.locator('.estimate-source a').count(), 2);
        await paint.getByRole('link', { name: 'Measurement' }).click();
        assert.match(await page.locator('.review-note:target').innerText(), /Replace 12 linear feet/);
        await page.evaluate(() => {
            const note = InspectionStore.get().observations.base;
            InspectionStore.saveObservation({ ...note, details: 'Replace six feet of baseboard.' });
        });
        assert.match(await paint.innerText(), /6 LF/);
        const token = await page.evaluate(() => InspectionStore.deleteReviewItem('observations', 'base'));
        assert.equal(await paint.locator('.estimate-quantity').count(), 0);
        await page.evaluate(key => InspectionStore.restoreReviewItem(key), token);
        assert.match(await paint.innerText(), /6 LF/);
        console.log('Xactimate scope, linked field photos, room grouping, offline edits and report downloads passed.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
