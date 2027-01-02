import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const appPath = process.env.FACTORY_TEST_APP_PATH ?? new URL('./app.tsx', import.meta.url);
const appSource = fs.readFileSync(appPath, 'utf8');

function extractFunction(name) {
  const start = appSource.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Expected function ${name} in app.tsx`);
  const nextFn = appSource.indexOf('\nfunction ', start + 1);
  return appSource.slice(start, nextFn === -1 ? undefined : nextFn);
}

test('FactoryPage establishes a container query context and keeps the tab bar from shrinking', () => {
  const source = extractFunction('FactoryPage');
  const tabsIdx = source.indexOf('overflow-x-auto border-b border-border');
  assert.notEqual(tabsIdx, -1, 'Expected scrollable factory tabs bar');
  const rootMatch = source.match(/<div className="([^"]+)">\s*<div className="([^"]*overflow-x-auto border-b border-border[^"]*)"/);
  assert.ok(rootMatch, 'Expected FactoryPage root wrapper around tabs bar');
  const root = new Set(rootMatch[1].split(/\s+/));
  const tabs = new Set(rootMatch[2].split(/\s+/));
  assert.ok(root.has('@container'), 'FactoryPage root must declare @container so narrow side panels match mobile scrolling');
  assert.ok(tabs.has('shrink-0'), 'Factory tabs bar must declare shrink-0');
  assert.ok(tabs.has('overflow-x-auto'), 'Factory tabs bar must keep horizontal scrolling');
});

test('FactoryView owns vertical scrolling and prevents its header from clipping or collapsing', () => {
  const source = extractFunction('FactoryView');
  const match = source.match(/return \(\s*<div className="([^"]+)">\s*<div className="([^"]*space-y-3[^"]*)"/);
  assert.ok(match, 'Expected FactoryView root and header wrappers');
  const root = new Set(match[1].split(/\s+/));
  const header = new Set(match[2].split(/\s+/));
  assert.ok(root.has('overflow-y-auto'), 'FactoryView must scroll vertically instead of clipping tall notices');
  assert.ok(root.has('overflow-x-hidden'), 'FactoryView must clip accidental horizontal overflow at page level');
  assert.ok(!root.has('overflow-hidden'), 'FactoryView must not use overflow-hidden, which blocks vertical scrolling');
  assert.ok(header.has('shrink-0'), 'FactoryView header (agents, controls, notices) must not shrink below its content');
});

test('Board scrolls naturally on narrow panels and keeps inner column scrolling at @3xl (48rem)', () => {
  const source = extractFunction('Board');
  const outerMatch = source.match(/return \(\s*<div className="([^"]+)">\s*<div className="([^"]*min-w-\[1080px\][^"]*)"/);
  assert.ok(outerMatch, 'Expected Board outer scroll container and 6-column grid');
  const outer = new Set(outerMatch[1].split(/\s+/));
  const grid = new Set(outerMatch[2].split(/\s+/));
  const colMatch = source.match(/<\/header>\s*<div className="([^"]+)">/);
  assert.ok(colMatch, 'Expected column task list container after header');
  const col = new Set(colMatch[1].split(/\s+/));

  // Narrow screens (< 48rem / 768px): sideways board scroll, no trapped inner vertical scroll, room above bottom edge.
  assert.ok(outer.has('overflow-x-auto'), 'Board must keep horizontal scrolling');
  assert.ok(outer.has('shrink-0'), 'Board must not collapse beneath tall notices on narrow panels');
  assert.ok(!outer.has('overflow-y-hidden'), 'Board must not trap overflow-y-hidden on narrow panels');
  assert.ok(outer.has('pb-20'), 'Board must leave bottom clearance on narrow panels');
  assert.ok(!grid.has('h-full'), 'Board grid must grow naturally on narrow panels');
  assert.ok(!col.has('overflow-y-auto'), 'Board columns must not trap vertical touch scroll on narrow panels');

  // Wide panels (>= 48rem / 768px): use @3xl (not @md, which is 28rem/448px in Tailwind v4).
  for (const token of [...outer, ...grid, ...col]) {
    assert.ok(!token.startsWith('@md:'), `Use @3xl: (48rem), not @md: (28rem), in ${token}`);
  }
  assert.ok(outer.has('@3xl:min-h-[15rem]'), 'Wide panels must keep a minimum board height when the page is short');
  assert.ok(outer.has('@3xl:flex-1'), 'Wide panels must fill remaining height');
  assert.ok(outer.has('@3xl:shrink'), 'Wide panels must allow shrinking down to min-h');
  assert.ok(outer.has('@3xl:overflow-y-hidden'), 'Wide panels must keep inner column scroll containment');
  assert.ok(outer.has('@3xl:pb-4'), 'Wide panels must keep standard bottom padding');
  assert.ok(grid.has('@3xl:h-full'), 'Wide panels must stretch the column grid to board height');
  assert.ok(grid.has('@3xl:items-stretch'), 'Wide panels must stretch columns evenly');
  assert.ok(col.has('@3xl:min-h-0') && col.has('@3xl:flex-1') && col.has('@3xl:overflow-y-auto'), 'Wide panels must keep internally scrolling columns');
});
