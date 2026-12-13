const { chromium, webkit } = require('playwright');

// Use the same simulated speech with each engine's real mobile layout.
// Chromium supplies its own camera. WebKit needs a video source in CI.
module.exports = async function mobileContext() {
    const mobile = { viewport: { width: 390, height: 710 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' };
    if (!process.env.APEX_WEBKIT) {
        return chromium.launchPersistentContext('', {
            ...mobile,
            ...(process.env.APEX_CHROMIUM ? { executablePath: process.env.APEX_CHROMIUM } : { channel: 'chrome' }),
            args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
        });
    }
    const context = await webkit.launchPersistentContext('', {
        ...mobile, executablePath: process.env.APEX_WEBKIT_PATH || undefined
    });
    await context.addInitScript(() => {
        Object.defineProperty(navigator, 'mediaDevices', { value: {
            async getUserMedia({ video, audio }) {
                if (!video || audio) throw new Error('Native speech should own the microphone.');
                const canvas = document.createElement('canvas');
                canvas.width = 380;
                canvas.height = 560;
                const ctx = canvas.getContext('2d');
                const stream = canvas.captureStream();
                const [track] = stream.getVideoTracks();
                const timer = setInterval(() => {
                    if (track.readyState === 'ended') return clearInterval(timer);
                    ctx.fillStyle = '#85786b';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.fillStyle = 'black';
                    ctx.fillText(String(Date.now()), 50, 50);
                    track.requestFrame?.();
                }, 80);
                return stream;
            }
        } });
    });
    return context;
};
