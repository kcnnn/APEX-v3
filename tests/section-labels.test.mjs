import test from 'node:test';
import assert from 'node:assert/strict';
import { elevationObservation, exteriorLocations, roofEaveName } from '../inspection-section-labels.js';

const elevationDetail = text => elevationObservation(text).label;

test('eave section names include roof edge and spoken variants, not component names alone', () => {
    for (const name of ['Roof - Eave', 'roof dash eave', 'Roof eaves', 'eave', 'Eaves', 'roof eve', 'roof-edge', 'edge of the roof']) {
        assert.equal(roofEaveName('I am at the ' + name + '. Shingle close-up.'), name);
    }
    for (const phrase of ['Roof overview', 'Front roof slope', 'Drip edge and fascia', 'Underlayment',
        'Roof shingle close-up', 'Not the roof eave', 'The evening before', 'Eve']) {
        assert.equal(roofEaveName(phrase), '');
    }
});

test('the direction of the elevation or slope stays separate from component positions', () => {
    assert.deepEqual([...exteriorLocations('Rear elevation, front door.')], ['rear']);
    assert.deepEqual([...exteriorLocations('Elevation front. The left side of the window is damaged.')], ['front']);
    assert.deepEqual([...exteriorLocations('This is the left roof slope.')], ['left-slope']);
    assert.deepEqual([...exteriorLocations('Roof slope, north.')], ['north']);
    assert.deepEqual([...exteriorLocations('The back side of the house.')], ['rear']);
    assert.deepEqual([...exteriorLocations('Not the right elevation. The left elevation.')], ['left']);
});

test('spoken exterior subjects follow the section name without repeating it', () => {
    assert.equal(elevationDetail('Hey, I’m at the front elevation.'), '');
    assert.equal(elevationDetail('Rear elevation overview with windows and a door.'), 'Overview');
    assert.equal(elevationDetail('This is the window.'), 'Window');
    assert.equal(elevationDetail('Window screen closeup.'), 'Window screen · Close-up');
    assert.equal(elevationDetail('Close up of the garage door.'), 'Garage door · Close-up');
    assert.equal(elevationDetail('Downspout with a tape measure.'), 'Downspout');
});

test('damage descriptions keep the spoken subject, detail and position', () => {
    assert.equal(elevationDetail('Window close-up of glazing bead damage.'), 'Window · Glazing bead damage · Close-up');
    assert.equal(elevationDetail('Rear window. Close up showing damage to the glazing bead.'), 'Window · Glazing bead damage · Close-up');
    assert.equal(elevationDetail('The front door has mechanical damage on the bottom right corner.'), 'Door · Mechanical damage at bottom right corner');
    assert.equal(elevationDetail('Mechanical damage at the lower-right corner of the door.'), 'Door · Mechanical damage at lower right corner');
    assert.equal(elevationDetail('Here is the front door. No hail damage, but there is mechanical damage.'), 'Door · Mechanical damage');
    assert.equal(elevationDetail('No hail damage, front door has mechanical damage on the bottom right corner.'), 'Door · Mechanical damage at bottom right corner');
});

test('uncertain or negated damage is never reported as a finding', () => {
    assert.equal(elevationDetail('The window shows no glazing bead damage.'), 'Window');
    assert.equal(elevationDetail('I don’t see any mechanical damage on the door.'), 'Door');
    assert.equal(elevationDetail('The window is free of glazing bead damage.'), 'Window');
    assert.equal(elevationDetail('Door with possible mechanical damage.'), 'Door');
    assert.equal(elevationDetail('Check for mechanical damage around the door.'), 'Door');
    assert.equal(elevationDetail('Is this mechanical damage on the door?'), 'Door');
    assert.equal(elevationDetail('Window with no damage. The door has mechanical damage.'), '');
    assert.equal(elevationDetail('Mechanical damage.'), '');
});
