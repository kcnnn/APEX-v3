const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const KEY = 'apex_inspection_record_v1';
const source = fs.readFileSync(path.join(__dirname, '..', 'inspection-store.js'), 'utf8');

function load(initial) {
    const local = new Map(initial === undefined ? [] : [[KEY, initial]]);
    const assets = new Map();
    const database = {
        close() {},
        transaction() {
            const tx = {
                objectStore: () => ({
                    put(value, key) { assets.set(key, value); return {}; },
                    get(key) { return { result: assets.get(key) }; }
                })
            };
            setImmediate(() => tx.oncomplete());
            return tx;
        }
    };
    const context = {
        console: { error() {} }, setTimeout, clearTimeout, crypto,
        CustomEvent: class {}, Event: class {},
        localStorage: { getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value) },
        indexedDB: { open() {
            const request = { result: database };
            setImmediate(() => request.onsuccess());
            return request;
        } },
        window: { addEventListener() {}, dispatchEvent() {} }
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    return { store: context.window.InspectionStore, stored: () => local.get(KEY), assets };
}

test('an unreadable record is never overwritten by an ordinary write', () => {
    const damaged = '{"id":"claim-1","photos":{';
    const { store, stored } = load(damaged);
    assert.equal(store.isUnreadable(), true);
    assert.throws(() => store.note('key', 'value'), /could not be read/);
    assert.throws(() => store.property({ address: 'x' }), /could not be read/);
    assert.equal(stored(), damaged);
});

test('replacing an unreadable record keeps its raw text', async () => {
    const damaged = '{"id":';
    const { store, assets } = load(damaged);
    await store.replaceInspection();
    assert.equal(store.isUnreadable(), false);
    assert.ok([...assets.values()].includes(damaged));
});

test('a first visit is writable', () => {
    const { store } = load();
    assert.equal(store.isUnreadable(), false);
    store.note('key', 'value');
    assert.equal(store.get().notes.key, 'value');
});

test('a replaced inspection can be returned to, even after replacing twice', async () => {
    const { store } = load();
    store.property({ address: 'First claim' });
    await store.replaceInspection();
    await store.replaceInspection();
    assert.equal(store.get().property, undefined);
    await store.undoRestore();
    assert.equal(store.get().property.address, 'First claim');
});
