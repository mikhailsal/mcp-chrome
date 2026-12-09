import { afterEach, describe, expect, jest, test } from '@jest/globals';
import * as fs from 'fs';
import fsReal from 'fs';
import * as os from 'os';
import * as path from 'path';
import { collectAllowedOrigins, EXTENSION_IDS_ENV, unpackedExtensionId } from './allowed-origins';
import { EXTENSION_ID } from './constant';
import { BrowserType, getBrowserConfig } from './browser-config';
import { createManifestContent } from './utils';

describe('allowed origins', () => {
  afterEach(() => {
    delete process.env[EXTENSION_IDS_ENV];
  });

  test('derives the unpacked extension id the way Chrome does', () => {
    expect(unpackedExtensionId('/opt/mcp-chrome/app/chrome-extension/.output/chrome-mv3-dev')).toBe(
      'eblaefeanbjkejingafgfbfmpfalflnc',
    );
  });

  test('keeps origins of existing manifests and adds configured ids', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-origins-'));
    const manifest = path.join(dir, 'host.json');
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        allowed_origins: ['chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', 'https://evil/'],
      }),
    );
    process.env[EXTENSION_IDS_ENV] = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb, not-an-id';
    try {
      const origins = collectAllowedOrigins([manifest, path.join(dir, 'missing.json')]);
      expect(origins[0]).toBe(`chrome-extension://${EXTENSION_ID}/`);
      expect(origins).toEqual(
        expect.arrayContaining([
          'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/',
          'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/',
        ]),
      );
      expect(origins).not.toContain('https://evil/');
      expect(new Set(origins).size).toBe(origins.length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/*
 * Value: protects=registration writes a manifest that still allows previously allowed origins and unpacked checkout builds;
 * fails_when=createManifestContent drops existing origins, the store id, or the checkout build id again;
 * why_new=only collectAllowedOrigins with explicit paths was tested, not the manifest registration writes; seam=none;
 * no_claim=file writing and Windows registry
 */
describe('registration manifest', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('createManifestContent keeps existing origins and adds the store id', async () => {
    // The manifest is passed in: a test must never write the user's real manifests.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-manifest-'));
    try {
      const file = path.join(dir, 'host.json');
      const kept = 'chrome-extension://cccccccccccccccccccccccccccccccc/';
      fs.writeFileSync(file, JSON.stringify({ allowed_origins: [kept] }));
      const manifest = await createManifestContent(file);
      expect(manifest.allowed_origins).toEqual(
        expect.arrayContaining([kept, `chrome-extension://${EXTENSION_ID}/`]),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("never copies origins from another browser's manifest", async () => {
    // jest.setup.js points the home folder at a temporary directory.
    const chromium = getBrowserConfig(BrowserType.CHROMIUM).userManifestPath;
    const inside = path.relative(os.homedir(), chromium);
    expect(inside.startsWith('..') || path.isAbsolute(inside)).toBe(false);
    fs.mkdirSync(path.dirname(chromium), { recursive: true });
    const other = 'chrome-extension://dddddddddddddddddddddddddddddddd/';
    fs.writeFileSync(chromium, JSON.stringify({ allowed_origins: [other] }));
    const chrome = getBrowserConfig(BrowserType.CHROME).userManifestPath;
    const manifest = await createManifestContent(chrome);
    expect(manifest.allowed_origins).not.toContain(other);
    expect(manifest.allowed_origins).toContain(`chrome-extension://${EXTENSION_ID}/`);
  });

  test('adds the id of an unpacked build found in the checkout', () => {
    if (process.platform === 'win32') return;
    const real = fsReal.existsSync;
    jest
      .spyOn(fsReal, 'existsSync')
      .mockImplementation((p) =>
        String(p).endsWith(path.join('chrome-mv3-dev', 'manifest.json')) ? true : real(p),
      );
    const origins = collectAllowedOrigins([]);
    const dir = path.resolve(
      __dirname,
      '..',
      '..',
      '..',
      'chrome-extension',
      '.output',
      'chrome-mv3-dev',
    );
    expect(origins).toContain(`chrome-extension://${unpackedExtensionId(dir)}/`);
  });
});
