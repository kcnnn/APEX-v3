import test from 'node:test';
import assert from 'node:assert/strict';
import { summaryDetails, supportedWording } from '../inspection-summary-evidence.js';

const bathroom = details => summaryDetails({ details, fieldCaptureShot: 'water-bathroom', dictated: true });

test('the bathroom walkthrough retains the specific fixture without inventing a cause or condition', () => {
    const text = bathroom("I observed the bathroom. I observed bathroom overview photos. I observed the bathroom vanity. " +
        "I observed under the bathroom vanity sink. I observed the bathroom vanity sink water supply line. " +
        "I recorded 'got got'. I noted the presence of heat.");
    assert.equal(text, 'I documented the water supply line at the bathroom vanity sink.');
});

test('camera narration, conversation and repeated fragments never become observations', () => {
    assert.equal(bathroom("I'm taking overview pictures of the bathroom. Here’s the vanity. " +
        "I could not get the camera to open. Got, got. Heat. How was your weekend?"), '');
    assert.equal(bathroom('Got got. The floor is dry. Heat. The floor is dry.'), 'The floor is dry.');
    assert.equal(bathroom('This is a picture of the swollen vanity panel.'), 'the swollen vanity panel.');
});

test('preserve relevant short findings, uncertainty, material, measurements and scope', () => {
    for (const detail of [
        'No moisture.', 'Heat damage at the outlet.', 'Baseboard 3½″.', 'The reading was 12.5%.',
        'No visible damage.', 'Possible microbial growth.', 'Unable to inspect the subfloor.',
        'The supply line may be leaking.', 'Replace 16 linear feet of trim.', 'Cultured marble vanity.',
        'Chipped trim.', 'The water was shut off.', 'No, no damage to the walls.',
        'The insured reported water under the sink.', 'The heat was not working.'
    ]) assert.equal(bathroom(detail), detail);
});

test('wording must be supported by the same observation and retain the condition', () => {
    const entry = { area: 'Bathroom', details: 'Staining under the sink.' };
    assert.ok(supportedWording(entry, 'I observed staining under the bathroom sink.'));
    assert.ok(!supportedWording(entry, 'I observed staining and heat under the bathroom sink.'));
    assert.ok(!supportedWording(entry, 'I observed the bathroom sink.'));
    assert.ok(!supportedWording(entry, 'I recorded got got.'));
});
