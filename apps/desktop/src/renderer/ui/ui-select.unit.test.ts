import assert from 'node:assert/strict';
import test from 'node:test';
import { groupPickerOptions } from './ui-select.js';

test('picker options without group labels keep their original order', () => {
  assert.deepEqual(
    groupPickerOptions([
      { value: 'first', label: 'First' },
      { value: 'second', label: 'Second' },
    ]),
    { sections: [], ungrouped: [0, 1] },
  );
});

test('picker group labels follow consecutive options, with ungrouped options at the end', () => {
  assert.deepEqual(
    groupPickerOptions([
      { value: 'custom', label: 'Custom' },
      { value: 'first', label: 'First', group: 'Providers' },
      { value: 'second', label: 'Second', group: 'Providers' },
      { value: 'third', label: 'Third', group: 'Gateways' },
      { value: 'other', label: 'Other' },
      { value: 'fourth', label: 'Fourth', group: 'Providers' },
    ]),
    {
      sections: [
        { label: 'Providers', indexes: [1, 2] },
        { label: 'Gateways', indexes: [3] },
        { label: 'Providers', indexes: [5] },
      ],
      ungrouped: [0, 4],
    },
  );
});
