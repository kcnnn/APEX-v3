const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch(process.env.APEX_CHROMIUM
        ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        const home = (process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/index.html';
        const workspaceLinks = page.locator('a[href^="inspection-workspace.html"]');
        await page.goto(home);
        assert.equal(await workspaceLinks.count(), 0);
        assert.ok(await page.getByRole('link', { name: 'AI settings' }).isVisible());
        assert.equal(await page.locator('#newInspection').isVisible(), false);
        assert.equal(await page.locator('.home-visual').isVisible(), true);
        await page.getByRole('link', { name: 'Start inspection' }).click();
        await page.waitForURL('**/inspection-capture.html');
        const before = await page.evaluate(() => {
            InspectionStore.property({address: 'Test address'});
            InspectionStore.note('fieldCapture', { loss: 'water', locationWorkflow: 'automatic', active: 'water-bathroom' });
            InspectionStore.saveObservation({section:'Miscellaneous', location:'Bathroom', details:'Water on floor.'});
            InspectionStore.note('fieldDraft', {section:'Miscellaneous', details:'Keep my draft'});
            localStorage.setItem('claude_api_key','synthetic-test-key');
            return InspectionStore.get().id;
        });

        await page.goto(home);
        assert.equal(await page.locator('#homeTitle').innerText(), 'Test address');
        assert.equal(await workspaceLinks.count(), 0);
        assert.equal(await page.locator('.home-visual').isVisible(), false);
        assert.equal(await page.locator('#homeDescription').innerText(), '0 photos · 1 note');
        await page.getByRole('link', { name: 'Continue inspection' }).click();
        await page.waitForURL('**/inspection-capture.html');
        assert.equal(await page.evaluate(() => InspectionStore.get().notes.fieldDraft.details), 'Keep my draft');
        await page.goto(home);
        await page.locator('#newInspection').click();
        await page.locator('#workspaceCancel').click();
        assert.equal(await page.evaluate(() => InspectionStore.get().id), before);
        await page.locator('#newInspection').click();
        await page.getByRole('link', {name: 'Back up the current inspection'}).click();
        await page.waitForURL('**/inspection-review.html#backup');
        await page.locator('#reviewContent .review-section').first().waitFor({state: 'attached'});
        assert.equal(await workspaceLinks.count(), 0);
        assert.equal(await page.getByRole('button', { name: 'Edit note', exact: true }).count(), 1);
        const [file] = await Promise.all([
            page.waitForEvent('download'),
            page.locator('#backup[open] [data-backup]').click()
        ]);
        const backup = JSON.parse(await readFile(await file.path(), 'utf8'));
        assert.equal(backup.record.id, before);
        assert.equal(backup.record.notes.fieldDraft.details, 'Keep my draft');
        assert.doesNotMatch(JSON.stringify(backup), /synthetic-test-key/);
        await page.goto(home);
        await page.locator('#newInspection').click();
        await page.locator('#workspaceNew').click();
        await page.waitForURL('**/inspection-capture.html');
        assert.notEqual(await page.evaluate(() => InspectionStore.get().id), before);
        assert.deepEqual(await page.evaluate(() => InspectionStore.get().notes), {});
        assert.equal(await page.evaluate(() => localStorage.getItem('claude_api_key')), 'synthetic-test-key');
        console.log('Start, resume, cancel, backup and deliberate replacement passed.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
