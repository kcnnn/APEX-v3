const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function checkCameraOnly(page) {
    const state = await page.evaluate(() => {
        window.scrollTo(0, document.documentElement.scrollHeight);
        const dock = document.querySelector('#captureDock[data-live]').getBoundingClientRect();
        const visibleDetails = [...document.querySelectorAll('.capture-details, .capture-details *, #cameraPrompts')]
            .filter(node => node.getClientRects().length).map(node => node.id || node.tagName);
        return { visibleDetails, scrollY, top: dock.top, bottom: dock.bottom, height: innerHeight };
    });
    assert.deepEqual(state.visibleDetails, [], 'no controls from the details panel are laid out below the camera');
    assert.equal(state.scrollY, 0, 'the page cannot scroll past the live viewfinder');
    assert.ok(Math.abs(state.top) <= 1 && Math.abs(state.bottom - state.height) <= 1,
        'camera fills the current viewport');
}

async function swipeUp(page) {
    const cdp = await page.context().newCDPSession(page);
    const { width, height } = page.viewportSize();
    for (const [i, fraction] of [.58, .48, .38, .28, .18].entries()) {
        await cdp.send('Input.dispatchTouchEvent', {
            type: i ? 'touchMove' : 'touchStart',
            touchPoints: [{ x: width * .4, y: height * fraction }]
        });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'swiping the live camera cannot reveal the page below');
}

async function checkViewfinder(browser, url, portrait, landscape) {
    const page = await browser.newPage({ viewport: portrait, hasTouch: true, isMobile: true });
    await page.addInitScript(() => {
        window.SpeechRecognition = class {
            start() {
                this.onstart();
                window.dictate = transcript => this.onresult({ results: [Object.assign([{ transcript }], { isFinal: false })] });
                window.dictate('Here is the overview of the bathroom. There is drywall.');
            }
            stop() { this.onend(); }
        };
        // Chromium's built-in test camera stays landscape even on a portrait phone.
        const source = document.createElement('canvas');
        const ctx = source.getContext('2d');
        window.rotateFeed = (width, height) => {
            source.width = width;
            source.height = height;
            ctx.fillStyle = '#4477aa';
            ctx.fillRect(0, 0, width, height);
            ctx.fillStyle = 'red';
            ctx.fillRect(0, 0, 24, 24);
            ctx.fillRect(width - 24, height - 24, 24, 24);
        };
        window.rotateFeed(540, 960);
        const getMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async options => {
            if (!options.video) return getMedia(options);
            const feed = window.feed = source.captureStream(10);
            // Chromium only sends a frame for a canvas that is still being painted.
            const timer = setInterval(() => feed.active ? ctx.fillRect(0, 0, 1, 1) : clearInterval(timer), 80);
            return feed;
        };
    });
    await page.goto(url);
    await page.locator('#typeOpeningNote').tap();
    await page.locator('#openingText').fill('Water damage in the bathroom.');
    await page.locator('#openingFallback button').tap();
    await page.locator('#openCamera').tap();
    const caption = page.locator('#captureDock #voiceText');
    const longDraft = 'Here is the overview of the bathroom. There is drywall. The baseboard is dry to the touch. ' +
        'I can see the sink and the toilet. Now here is the door casing on the right.';
    async function checkLatestWords() {
        assert.equal(await caption.inputValue(), longDraft);
        await page.waitForFunction(() => {
            const field = document.querySelector('#captureDock #voiceText');
            return field.scrollHeight > field.clientHeight &&
                Math.abs(field.scrollHeight - field.scrollTop - field.clientHeight) <= 1;
        }, null, { timeout: 3000 });
    }
    for (const viewport of [portrait, landscape]) {
        if (viewport === landscape) {
            await page.setViewportSize(landscape);
            await page.evaluate(() => window.rotateFeed(960, 540));
        }
        await page.waitForFunction(width => document.querySelector('#preview').videoWidth === width &&
            !document.querySelector('#shutter').disabled, viewport === portrait ? 540 : 960);
        await checkCameraOnly(page);
        const frame = await page.locator('#preview').evaluate(video => {
            // Measure the picture itself, excluding any black bars in the video element.
            const rect = video.getBoundingClientRect();
            const scale = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight);
            const width = video.videoWidth * scale, height = video.videoHeight * scale;
            const fits = ['contain', 'scale-down'].includes(getComputedStyle(video).objectFit) ||
                (Math.abs(width - rect.width) < 1 && Math.abs(height - rect.height) < 1);
            const visible = rect.x >= -1 && rect.y >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1 &&
                [-.45, 0, .45].every(offset => document.elementFromPoint(
                    rect.x + rect.width / 2 + width * offset, rect.y + rect.height / 2) === video);
            return { width, height, fits, visible, overflow: document.documentElement.scrollWidth > innerWidth };
        });
        const size = Math.round(frame.width) + '×' + Math.round(frame.height) + ' on ' + viewport.width + '×' + viewport.height;
        assert.ok(frame.fits && frame.visible && !frame.overflow, 'complete camera frame fits on screen, ' + size);
        assert.ok(frame.height >= viewport.height * .7, 'live picture should fill at least 70% of screen height, ' + size);
        if (viewport === portrait) assert.ok(frame.width >= portrait.width * .8, 'expected at least 80% portrait width, ' + size);
        assert.match(await page.locator('#voiceText').inputValue(), /overview of the bathroom/);
        for (const id of ['voice', 'shutter', 'voiceText']) {
            assert.ok(await page.locator('#' + id).evaluate(element => {
                const box = element.getBoundingClientRect();
                return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
            }), id + ' is visible and reachable without scrolling');
        }
        if (viewport === portrait) {
            await page.evaluate(text => window.dictate(text), longDraft);
            await page.locator('#shutter').tap();
            const box = await caption.boundingBox();
            assert.ok(box.y >= (await page.locator('#preview').boundingBox()).height &&
                box.y + box.height <= (await page.locator('#shutter').boundingBox()).y,
                'live words sit between the viewfinder and the shutter');
        }
        await checkLatestWords();
    }
    // Rewrapping the same partial result must keep its last words on screen.
    await page.setViewportSize(portrait);
    await page.evaluate(() => window.rotateFeed(540, 960));
    await checkLatestWords();
    await page.getByRole('button', { name: 'Stop voice note' }).tap();
    await page.locator('#cameraFollowup').filter({ hasText: /texture/i }).tap();
    await checkCameraOnly(page);
    assert.match(await page.locator('#cameraTarget').innerText(), /texture/i);
    assert.ok(await page.evaluate(() => document.querySelector('#preview').srcObject === window.feed),
        'choosing an inline follow-up keeps the viewfinder live');
    await page.locator('#closeCamera').tap();
    assert.equal(await page.evaluate(() => window.feed.active), false);
    await page.locator('#fieldFollowups').getByRole('button', { name: /moisture meter/ }).waitFor();
    await page.locator('#savedFieldNotes').getByText(/overview of the bathroom/).waitFor();
    await page.locator('#sectionPicker').waitFor();
    await page.waitForFunction(() => Object.values(InspectionStore.get().photos)[0]?.storageStatus === 'saved');
    const original = await page.evaluate(async () => {
        const image = new Image();
        image.src = await InspectionStore.getPhoto(Object.keys(InspectionStore.get().photos)[0]);
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const redAt = (x, y) => ctx.getImageData(x, y, 1, 1).data[0] > 220;
        return [image.width, image.height, redAt(8, 8), redAt(image.width - 8, image.height - 8)];
    });
    assert.deepEqual(original, [540, 960, true, true], 'full-resolution portrait original retains both corner markers');
    await page.close();
}

(async () => {
    const browser = await chromium.launch({
        ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
    });
    try {
        const portrait = { width: 390, height: 720 };
        const landscape = { width: 720, height: 350 };
        const page = await browser.newPage({ viewport: portrait, hasTouch: true, isMobile: true });
        const url = (process.env.APEX_TEST_URL || 'http://127.0.0.1:8000') + '/inspection-capture.html';
        await page.addInitScript(() => {
            window.SpeechRecognition = class {
                start() { this.onstart(); }
                stop() { this.onend(); }
            };
        });
        await page.goto(url);
        await page.getByRole('button', { name: 'Type opening note' }).tap();
        await page.getByLabel('Opening note', { exact: true }).fill('I am here to inspect a hail loss.');
        await page.getByRole('button', { name: 'Use this note' }).tap();
        await page.getByRole('button', { name: 'Open camera' }).tap();
        const shutter = page.getByRole('button', { name: 'Take photo' });
        await page.waitForFunction(() => !document.querySelector('#shutter').disabled);
        await page.evaluate(() => { window.originalStream = document.querySelector('video').srcObject; });

        // Shrinking and expanding the browser toolbar changes the available height.
        for (const viewport of [portrait, { width: 390, height: 635 }, portrait, landscape, { width: 320, height: 568 }, portrait]) {
            await page.setViewportSize(viewport);
            await checkCameraOnly(page);
            for (const id of ['shutter', 'voice', 'addPhoto']) {
                const box = await page.locator('#' + id).boundingBox();
                assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, id + ' is reachable');
                assert.ok(box.height >= 44, id + ' has a touch-sized target');
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
            assert.equal(await page.evaluate(() => document.querySelector('video').srcObject === window.originalStream), true);
            if (viewport === landscape) {
                const preview = await page.locator('#preview').boundingBox();
                const button = await shutter.boundingBox();
                assert.ok(button.x >= preview.x + preview.width, 'landscape shutter is beside the preview');
            }
        }

        await shutter.tap();
        await page.locator('#progressText').getByText('1 photo captured').waitFor();
        await swipeUp(page);
        await checkCameraOnly(page);
        await page.getByRole('button', { name: 'Stop voice note' }).tap();
        await page.locator('#voice:enabled:not([data-recording])').waitFor();
        await checkCameraOnly(page);
        await page.locator('#voice').tap();
        await page.locator('#voice[data-recording]').waitFor();
        await checkCameraOnly(page);
        await page.locator('#closeCamera').tap();
        await page.locator('#photoLocations').waitFor();
        await page.getByRole('button', { name: 'Type a note' }).tap();
        const note = page.getByLabel('Field note', { exact: true });
        await note.fill('Window screen damaged at front elevation.');
        await page.setViewportSize({ width: 390, height: 400 });
        assert.equal(await note.evaluate(element => element === document.activeElement), true);
        assert.equal(await note.inputValue(), 'Window screen damaged at front elevation.');
        assert.equal(await note.evaluate(element => getComputedStyle(element).fontSize), '16px');
        await page.setViewportSize(landscape);
        assert.equal(await note.inputValue(), 'Window screen damaged at front elevation.');
        assert.equal(await note.evaluate(element => element === document.activeElement), true);
        await page.getByRole('button', { name: 'Save note' }).tap();
        await page.getByText('Note saved on this device.', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Open camera' }).tap();
        await page.locator('#shutter:enabled').waitFor();
        await checkCameraOnly(page);
        await shutter.tap();
        await page.locator('#progressText').getByText('2 photos captured').waitFor();
        await page.locator('#newCaptureSection').tap();
        await page.locator('#nameCaptureSection').waitFor();
        await page.locator('#shutter:enabled').waitFor();
        await checkCameraOnly(page);
        await swipeUp(page);
        await checkCameraOnly(page);
        await page.close();
        await checkViewfinder(browser, url, portrait, landscape);
        console.log('Portrait and landscape camera controls, focus retention, and text entry passed.');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
