import { ed25519 } from '@noble/curves/ed25519';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearStoredLicense, getLicenseStatus, isDocTypeFree, isPresetProBuild,
  loadStoredLicense, saveStoredLicense, verifyLicenseKey
} from './license';

const fixtureSeed = new Uint8Array(32).fill(7);
const fixturePublicKey = Array.from(ed25519.getPublicKey(fixtureSeed), byte => byte.toString(16).padStart(2, '0')).join('');
const payload = { id: 'example-01', plan: 'pro', buyer: '云岫工作室', iat: '2026-05-18T00:00:00Z' };
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const payloadBytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));
const message = payloadBytes(payload);
const signature = ed25519.sign(message, fixtureSeed);
const validKey = `INVKT-${encode(message)}.${encode(signature)}`;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('verifyLicenseKey', () => {
  it('verifies an Ed25519 signature and decodes the UTF-8 payload', () => {
    expect(verifyLicenseKey(validKey, fixturePublicKey)).toEqual({ valid: true, payload });
  });

  it('trims whitespace at the ends of the key', () => {
    expect(verifyLicenseKey(` \t${validKey}\r\n`, fixturePublicKey)).toEqual({ valid: true, payload });
  });

  it('rejects a tampered signature', () => {
    const altered = signature.slice();
    altered[0] ^= 1;
    expect(verifyLicenseKey(`INVKT-${encode(message)}.${encode(altered)}`, fixturePublicKey)).toEqual({ valid: false });
  });

  it('rejects a tampered payload', () => {
    const altered = payloadBytes({ ...payload, buyer: 'Other buyer' });
    expect(verifyLicenseKey(`INVKT-${encode(altered)}.${encode(signature)}`, fixturePublicKey)).toEqual({ valid: false });
  });

  it('rejects a signed payload with an invalid field or non-PRO plan', () => {
    const invalid = payloadBytes({ ...payload, id: 123 });
    const key = `INVKT-${encode(invalid)}.${encode(ed25519.sign(invalid, fixtureSeed))}`;
    expect(verifyLicenseKey(key, fixturePublicKey)).toEqual({ valid: false });

    const freePlan = payloadBytes({ ...payload, plan: 'free' });
    const freeKey = `INVKT-${encode(freePlan)}.${encode(ed25519.sign(freePlan, fixtureSeed))}`;
    expect(verifyLicenseKey(freeKey, fixturePublicKey)).toEqual({ valid: false });
  });

  it('rejects the wrong prefix and the wrong public key', () => {
    expect(verifyLicenseKey(validKey.replace('INVKT-', 'WRONG-'), fixturePublicKey)).toEqual({ valid: false });
    expect(verifyLicenseKey(validKey)).toEqual({ valid: false });
    expect(verifyLicenseKey(validKey, 'invalid hex')).toEqual({ valid: false });
  });

  it.each(['', 'INVKT-', 'INVKT-abc', 'INVKT-abc.def.ghi', 'INVKT-.abc', 'INVKT-!!.abc', 'INVKT-ab.AA'])(
    'rejects a malformed key %j', key => {
      expect(verifyLicenseKey(key, fixturePublicKey)).toEqual({ valid: false });
    }
  );
});

describe('license status', () => {
  it('stores a trimmed key, verifies it on load and supports clearing it', () => {
    vi.stubEnv('VITE_PRESET_PRO', 'false');
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key)
    });
    expect(saveStoredLicense(` ${validKey} `)).toBe(true);
    expect(storage.get('invoicekit_studio_license_v1')).toBe(validKey);
    expect(loadStoredLicense()).toBe(validKey);
    expect(getLicenseStatus(fixturePublicKey)).toEqual({ active: true, preset: false, key: validKey, payload });
    expect(getLicenseStatus()).toEqual({ active: false, preset: false });
    expect(clearStoredLicense()).toBe(true);
    expect(loadStoredLicense()).toBeNull();
  });

  it('allows preset Pro without storage and otherwise handles unavailable storage', () => {
    vi.stubGlobal('localStorage', undefined);
    vi.stubEnv('VITE_PRESET_PRO', 'false');
    expect(getLicenseStatus()).toEqual({ active: false, preset: false });
    expect(loadStoredLicense()).toBeNull();
    expect(saveStoredLicense(validKey)).toBe(false);
    expect(clearStoredLicense()).toBe(false);

    vi.stubEnv('VITE_PRESET_PRO', 'true');
    expect(isPresetProBuild()).toBe(true);
    expect(getLicenseStatus()).toEqual({ active: true, preset: true });
  });

  it('only allows quote on the free tier', () => {
    expect(isDocTypeFree('quote')).toBe(true);
    for (const docType of ['expense', 'receipt', 'Quote', 'unknown']) {
      expect(isDocTypeFree(docType)).toBe(false);
    }
  });
});
