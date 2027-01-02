import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PLATFORMS,
  mayChangePlatform,
  resolvePlatform,
  suggestPlatform,
  touchesXcode,
} from './platform.ts';

test('PLATFORMS lists any, mac, linux', () => {
  assert.deepEqual(PLATFORMS, ['any', 'mac', 'linux']);
});

test('resolvePlatform prefers task, then project, then repository Xcode dirs', () => {
  assert.deepEqual(
    resolvePlatform({ platform: 'linux', by: 'person' }, 'mac', ['ios']),
    { platform: 'linux', source: 'person' },
  );
  assert.deepEqual(
    resolvePlatform(null, 'mac', ['ios']),
    { platform: 'mac', source: 'project' },
  );
  assert.deepEqual(
    resolvePlatform(null, 'any', ['ios']),
    { platform: 'any', source: 'project' },
  );
  assert.deepEqual(
    resolvePlatform(null, null, ['ios']),
    { platform: 'undecided', xcodeDirs: ['ios'] },
  );
  assert.deepEqual(
    resolvePlatform(null, null, ['.']),
    { platform: 'undecided', xcodeDirs: ['.'] },
  );
  assert.deepEqual(
    resolvePlatform(null, null, []),
    { platform: 'any', source: 'repo' },
  );
  assert.deepEqual(
    resolvePlatform(null, null, ['.swiftpm/xcode']),
    { platform: 'any', source: 'repo' },
  );
});

test('touchesXcode handles non-Xcode repos, Swift packages, root projects, and nested Xcode dirs', () => {
  // Swift package with no Xcode project: never matches .swift or .swiftpm/
  assert.equal(touchesXcode(['Package.swift', 'Sources/App/main.swift'], []), false);
  assert.equal(touchesXcode(['.swiftpm/xcode/package.xcworkspace/contents.xcworkspacedata'], []), false);
  // Adding the first .xcodeproj or .xcworkspace counts in any repo
  assert.equal(touchesXcode(['ios/App.xcodeproj/project.pbxproj'], []), true);
  assert.equal(touchesXcode(['App.xcworkspace/contents.xcworkspacedata'], []), true);
  // Repo with nested Xcode dir
  assert.equal(touchesXcode(['ios/README.md'], ['ios']), true);
  assert.equal(touchesXcode(['server/index.ts'], ['ios']), false);
  assert.equal(touchesXcode(['web/App.swift'], ['ios']), true);
  assert.equal(touchesXcode(['web/View.xib'], ['ios']), true);
  assert.equal(touchesXcode(['web/Main.storyboard'], ['ios']), true);
  assert.equal(touchesXcode(['app/App.entitlements'], ['ios']), true);
  assert.equal(touchesXcode(['config/Release.xcconfig'], ['ios']), true);
  assert.equal(touchesXcode(['Resources/Assets.xcassets/AppIcon.appiconset/Contents.json'], ['ios']), true);
  assert.equal(touchesXcode(['Resources/.xcassets/icon.png'], ['ios']), true);
  assert.equal(touchesXcode(['.swiftpm/xcode/Foo.swift'], ['ios']), false);
  // Root Xcode project ("."): folder test is off, only file types / bundles count
  assert.equal(touchesXcode(['server/index.ts'], ['.']), false);
  assert.equal(touchesXcode(['README.md'], ['.']), false);
  assert.equal(touchesXcode(['App.swift'], ['.']), true);
  assert.equal(touchesXcode(['App.xcodeproj/project.pbxproj'], ['.']), true);
  assert.equal(touchesXcode(['Resources/Assets.xcassets/Contents.json'], ['.']), true);
});

test('mayChangePlatform enforces person vs lead/page permissions', () => {
  for (const who of ['person']) {
    for (const task of [null, { platform: 'mac', by: 'person' }, { platform: 'mac', by: 'lead' }, { platform: 'any', by: 'person' }]) {
      for (const project of [null, 'any', 'mac', 'linux']) {
        for (const to of [null, 'any', 'mac', 'linux']) {
          assert.equal(mayChangePlatform({ who, task, project, to }), true);
        }
      }
    }
  }
  for (const who of ['lead', 'page']) {
    assert.equal(mayChangePlatform({ who, task: null, project: null, to: 'mac' }), true);
    assert.equal(mayChangePlatform({ who, task: null, project: 'any', to: 'linux' }), true);
    assert.equal(mayChangePlatform({ who, task: { platform: 'any', by: 'lead' }, project: null, to: 'mac' }), true);
    assert.equal(mayChangePlatform({ who, task: { platform: 'any', by: 'factory' }, project: null, to: 'mac' }), true);
    assert.equal(mayChangePlatform({ who, task: { platform: 'any', by: 'person' }, project: null, to: 'mac' }), false);
    assert.equal(mayChangePlatform({ who, task: { platform: 'mac', by: 'lead' }, project: null, to: 'any' }), false);
    assert.equal(mayChangePlatform({ who, task: { platform: 'mac', by: 'factory' }, project: null, to: null }), false);
    assert.equal(mayChangePlatform({ who, task: { platform: 'mac', by: 'lead' }, project: null, to: 'mac' }), false);
    assert.equal(mayChangePlatform({ who, task: null, project: 'mac', to: 'mac' }), false);
    assert.equal(mayChangePlatform({ who, task: null, project: 'linux', to: 'mac' }), false);
    assert.equal(mayChangePlatform({ who, task: null, project: 'linux', to: 'any' }), false);
  }
});

test('suggestPlatform recognizes Apple keywords and Xcode folders without false positives', () => {
  assert.equal(suggestPlatform('Fix button', 'Update web layout', ['ios']), 'any');
  assert.equal(suggestPlatform('Fix iOS crash', '', ['ios']), 'mac');
  assert.equal(suggestPlatform('Update layout', 'Check on iPadOS and Simulator', ['ios']), 'mac');
  assert.equal(suggestPlatform('macOS menu bar', '', []), 'mac');
  assert.equal(suggestPlatform('Upgrade Xcode', '', []), 'mac');
  assert.equal(suggestPlatform('SwiftUI row', '', []), 'mac');
  assert.equal(suggestPlatform('Fix ios/ build', '', ['ios']), 'mac');
  assert.equal(suggestPlatform('Build nested', 'Under apps/mobile.', ['apps/mobile']), 'mac');
  assert.equal(suggestPlatform('Curious bug.', 'Periods should not match.', ['.']), 'any');
  assert.equal(suggestPlatform('Curious bug', 'Nothing apple here', ['ios']), 'any');
});
