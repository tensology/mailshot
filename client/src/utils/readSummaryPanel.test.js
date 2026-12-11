import assert from 'node:assert/strict';
import test from 'node:test';

import { clampReadSummaryPosition } from './readSummaryPanel.js';

test('docking at the bottom right keeps the player inside the viewport', () => {
    assert.deepEqual(clampReadSummaryPosition({
        x: 1200,
        y: 800,
        viewportWidth: 1200,
        viewportHeight: 800,
        panelWidth: 384,
        panelHeight: 160
    }), {
        x: 800,
        y: 624
    });
});

test('read summary position stays inside the viewport', () => {
    assert.deepEqual(clampReadSummaryPosition({
        x: -50,
        y: 900,
        viewportWidth: 1200,
        viewportHeight: 800,
        panelWidth: 384,
        panelHeight: 160
    }), {
        x: 16,
        y: 624
    });

    assert.deepEqual(clampReadSummaryPosition({
        x: 700,
        y: 300,
        viewportWidth: 1200,
        viewportHeight: 800,
        panelWidth: 384,
        panelHeight: 160
    }), {
        x: 700,
        y: 300
    });
});
