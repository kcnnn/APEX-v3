function waveFile(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const header = new DataView(buffer);
    const writeTag = (offset, tag) => {
        for (let index = 0; index < tag.length; index++) header.setUint8(offset + index, tag.charCodeAt(index));
    };
    writeTag(0, 'RIFF');
    header.setUint32(4, buffer.byteLength - 8, true);
    writeTag(8, 'WAVE');
    writeTag(12, 'fmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, sampleRate, true);
    header.setUint32(28, sampleRate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    writeTag(36, 'data');
    header.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => {
        header.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true);
    });
    return new Blob([buffer], { type: 'audio/wav' });
}

// Boost a quiet phrase on the joined preview copy only. Leave the recorder
// and the timestamped recovery buffers at their original levels.
function previewPhrase(samples) {
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    if (peak > 0 && peak < 0.08) {
        const gain = Math.min(32, 0.08 / peak);
        for (let i = 0; i < samples.length; i++) samples[i] *= gain;
    }
    return samples;
}

// Use the same language for live previews, saved audio and timed camera clips.
export function transcriptionForm(file, filename, timed = false) {
    const form = new FormData();
    form.set('file', file, filename);
    form.set('language', 'en');
    form.set('model', timed ? 'whisper-1' : 'gpt-4o-mini-transcribe');
    // Whisper uses its prompt as preceding transcript text, not instructions.
    if (!timed) form.set('prompt', 'Transcribe only the spoken English. Omit filler sounds and silence. Preserve names, measurements and units.');
    if (timed) {
        form.set('response_format', 'verbose_json');
        form.append('timestamp_granularities[]', 'segment');
        form.append('timestamp_granularities[]', 'word');
    }
    return form;
}

// Keep a single microphone owner. The recorder saves the original while the
// preview reads short, silent-output buffers from the very same audio track.
export function startVoicePreview(onText, onStatus = () => {}, onLevel = () => {}) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!navigator.onLine || !window.isAPIKeyConfigured() || !Context) return;
    let audio;
    try { audio = new Context(); }
    catch { return; }

    const queued = [];
    const passages = [];
    let source, processor, track, watchdog, startup, request, flushed;
    let stopped = false;
    let usingFallback = false;
    let blocked = false;
    let lastInput, lastSignal;
    let reconnected = false;
    let missingSignal = false;
    let noiseFloor = 0.002;
    let backup = [];
    let backupLength = 0;
    let audibleInput = false;
    let parts = [];
    let length = 0;
    let voiced = 0;
    let quiet = 0;
    const rate = audio.sampleRate;
    const discardBackup = () => { backup = undefined; };
    function resume() {
        if (!stopped && audio.state !== 'running') void audio.resume().catch(() => {});
    }
    // Unlock during the user gesture, then retry when WebKit hands over the
    // camera and microphone or returns from an audio interruption.
    resume();
    // Begin loading while the camera is opening, before the first spoken word.
    async function prepareWorklet() {
        if (!audio.audioWorklet || !window.AudioWorkletNode) return false;
        try {
            await audio.audioWorklet.addModule(new URL('./inspection-voice-processor.js?v=3', import.meta.url));
            return true;
        } catch { return false; }
    }
    const ready = prepareWorklet();
    function disconnect() {
        if (!processor) return;
        if (processor.port) {
            processor.port.onmessage = null;
            processor.onprocessorerror = null;
        } else processor.onaudioprocess = null;
        source?.disconnect();
        processor.disconnect();
        processor = undefined;
    }
    function stop() {
        if (stopped) return;
        stopped = true;
        clearTimeout(startup);
        clearInterval(watchdog);
        document.removeEventListener('click', resume);
        track?.removeEventListener('unmute', resume);
        request?.abort();
        queued.length = 0;
        discardBackup();
        disconnect();
        void audio.close().catch(() => {});
    }
    const join = buffers => {
        const result = new Float32Array(buffers.reduce((size, part) => size + part.length, 0));
        let offset = 0;
        for (const part of buffers) {
            result.set(part, offset);
            offset += part.length;
        }
        return result;
    };

    async function transcribe() {
        if (request || stopped || blocked) return;
        while (queued.length && !stopped && !blocked) {
            if (!navigator.onLine || !window.isAPIKeyConfigured()) {
                onStatus('Recording · Live text unavailable', 'Audio will be saved on this device.');
                return;
            }
            // Safari versions without AbortSignal.any still need a cancellable
            // request. A timeout must release the queue for the next phrase.
            const controller = new AbortController();
            request = controller;
            const timer = setTimeout(() => controller.abort(), 10000);
            try {
                if (!passages.length) onStatus('Transcribing…', 'Listening for words…');
                const form = transcriptionForm(waveFile(queued.shift(), rate), 'live-voice.wav');
                const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
                    method: 'POST', body: form,
                    headers: { Authorization: 'Bearer ' + window.getAPIKey() },
                    signal: controller.signal
                });
                if (stopped) return;
                if (!response.ok) {
                    blocked = [401, 403, 429].includes(response.status);
                    if (!blocked) throw new Error('Live transcription failed');
                    onStatus(response.status === 429 ? 'Recording · Transcription rate limit reached'
                        : 'Recording · Check your OpenAI key', 'Audio will be saved on this device.');
                    return;
                }
                const text = window.InspectionStore.cleanFieldTranscript((await response.json()).text);
                if (stopped) return;
                if (text) {
                    passages.push(text);
                    onText(passages.join(' '));
                }
                onStatus(passages.length ? 'Live dictation' : 'Recording · No words recognized yet', 'Listening for speech…');
            } catch {
                if (!stopped) onStatus('Recording · Live text delayed', 'The full recording will be checked after you stop.');
            } finally {
                clearTimeout(timer);
                request = undefined;
            }
        }
    }

    function receive(samples) {
        if (stopped || !samples.length) return;
        lastInput = performance.now();
        // A frame can already be queued when the track is muted. Keep
        // the time offset without treating those samples as new speech.
        if (track.muted) samples = new Float32Array(samples.length);
        // Preserve silence for timestamp alignment if the recorder returns
        // zero bytes. Bound this copy even when the recorder never responds.
        if (backup) {
            backupLength += samples.length;
            if (backupLength > rate * 60) discardBackup();
            else backup.push(samples);
        }
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const level = Math.sqrt(energy / samples.length);
        onLevel(level);
        if (level > 0) {
            lastSignal = lastInput;
            if (missingSignal && !blocked && !request) {
                missingSignal = false;
                onStatus(passages.length ? 'Live dictation' : 'Listening…', 'Describe what you see…');
            }
        }
        // In a quiet room, speech may be well below the usual 0.002 RMS.
        // Listen for a sustained rise above the room's background level.
        const threshold = Math.max(0.00035, Math.min(0.002, noiseFloor * 2));
        // Follow a steady hum slowly, but adjust to a quieter room immediately.
        noiseFloor = Math.min(level, noiseFloor * 0.95 + level * 0.05);
        if (level >= threshold) {
            voiced += samples.length;
            quiet = 0;
            if (voiced >= rate * 0.12) audibleInput = true;
        } else {
            quiet += samples.length;
            if (quiet >= rate * 0.2 && voiced < rate * 0.12) voiced = 0;
        }
        if (blocked || flushed) return;
        parts.push(samples);
        length += samples.length;
        // Keep a little leading silence. An isolated word after a long
        // pause should start a fresh phrase rather than straddle two clips.
        if (!voiced && length > rate * 0.3) length -= parts.shift().length;
        const phraseEnd = voiced >= rate * 0.12 && quiet >= rate * 0.3;
        if (length < rate * (passages.length ? 2.5 : 1.6) && !(phraseEnd && length >= rate)) return;
        if (voiced >= rate * 0.12) {
            if (queued.length === 2) queued.shift();
            queued.push(previewPhrase(join(parts)));
            void transcribe();
        }
        parts = [];
        length = voiced = quiet = 0;
    }

    function useFallback() {
        if (stopped || usingFallback || flushed) return;
        usingFallback = true;
        clearTimeout(startup);
        disconnect();
        try {
            // WebKit can expose AudioWorklet yet reject its module or never
            // deliver the first frame. This path never acquires another mic.
            processor = audio.createScriptProcessor(4096, 1, 1);
            processor.onaudioprocess = event => {
                event.outputBuffer.getChannelData(0).fill(0);
                receive(event.inputBuffer.getChannelData(0).slice());
            };
            source.connect(processor);
            processor.connect(audio.destination);
        } catch {
            clearInterval(watchdog);
            queueMicrotask(() => {
                if (!stopped) onStatus('Recording · Live text unavailable', 'The full recording will be checked after you stop.');
            });
        }
    }
    return {
        async attach(microphone) {
            if (stopped) return;
            try {
                track = microphone.getAudioTracks()[0];
                track.addEventListener('unmute', resume);
                document.addEventListener('click', resume);
                resume();
                source = audio.createMediaStreamSource(microphone);
                lastInput = lastSignal = performance.now();
                watchdog = setInterval(() => {
                    if (stopped || flushed) return;
                    const now = performance.now();
                    resume();
                    // WebKit sometimes delivers a steady stream of zeroes.
                    // Repair only the preview graph, once per take. The same
                    // mic, recorder, shutter clock and accepted words stay live.
                    const stalled = now - lastInput > 1400 || now - lastSignal > 2200;
                    if (stalled && !reconnected && !track.muted && processor) {
                        reconnected = true;
                        try {
                            const fresh = audio.createMediaStreamSource(microphone);
                            fresh.connect(processor);
                            source.disconnect();
                            source = fresh;
                        } catch { /* Keep the existing source if WebKit rejects a second node. */ }
                        if (!usingFallback && audio.createScriptProcessor) useFallback();
                    }
                    // A pause or a delayed transcription isn't a mic error.
                    if (blocked || request || missingSignal) return;
                    if (track.muted || now - lastInput > 3000 || (!audibleInput && now - lastSignal > 6500)) {
                        missingSignal = true;
                        onStatus(track.muted ? 'Microphone muted' : 'No live mic signal',
                            'If you’re speaking, stop and restart the voice note.');
                    }
                }, 750);
                // Bound the wait for the module. Once connected, let the
                // worklet buffer audio even during a slow camera frame.
                if (audio.createScriptProcessor) startup = setTimeout(useFallback, 300);
                if (!await ready) return useFallback();
                clearTimeout(startup);
                if (stopped || usingFallback) return;
                processor = new AudioWorkletNode(audio, 'apex-voice-preview');
                processor.onprocessorerror = useFallback;
                processor.port.onmessage = ({ data }) => {
                    receive(data.samples);
                    if (data.final) flushed?.();
                };
                source.connect(processor);
                processor.connect(audio.destination);
            } catch {
                useFallback();
            }
        },
        discardBackup,
        async recover() {
            try {
                if (!processor || !backup) return null;
                if (processor.port) {
                    await new Promise(resolve => {
                        flushed = resolve;
                        processor.port.postMessage('flush');
                        setTimeout(resolve, 300);
                    });
                }
                return audibleInput && backup ? waveFile(join(backup), rate) : null;
            } catch {
                return null;
            } finally {
                stop();
            }
        },
        stop
    };
}
