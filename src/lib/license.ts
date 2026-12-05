import { ed25519 } from '@noble/curves/ed25519';
import { LICENSE_PUBLIC_KEY_HEX } from './publicKey';

const PREFIX = 'INVKT-';
const STORAGE_KEY = 'invoicekit_studio_license_v1';

export interface LicensePayload {
  id: string;
  plan: string;
  buyer: string;
  iat: string;
}

export interface LicenseStatus {
  active: boolean;
  preset: boolean;
  key?: string;
  payload?: LicensePayload;
}

export const FREE_LIMITS = { maxItems: 3, freeDocTypes: ['quote'] as const } as const;

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid Base64URL');
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = atob(base64);
  if (btoa(bytes).replace(/=+$/, '') !== base64) throw new Error('Non-canonical Base64URL');
  return Uint8Array.from(bytes, char => char.charCodeAt(0));
}

function isLicensePayload(value: unknown): value is LicensePayload {
  if (typeof value !== 'object' || value === null) return false;
  const { id, plan, buyer, iat } = value as Record<string, unknown>;
  return (
    [id, plan, buyer, iat].every(field => typeof field === 'string' && field.trim() !== '') &&
    (plan as string).trim().toUpperCase() === 'PRO'
  );
}

export function verifyLicenseKey(
  rawKey: string,
  publicKeyHex: string = LICENSE_PUBLIC_KEY_HEX
): { valid: true; payload: LicensePayload } | { valid: false } {
  const key = rawKey.trim();
  if (!key.startsWith(PREFIX)) return { valid: false };
  const parts = key.slice(6).split('.');
  if (parts.length !== 2) return { valid: false };

  try {
    const message = decodeBase64Url(parts[0]);
    const signature = decodeBase64Url(parts[1]);
    if (!ed25519.verify(signature, message, publicKeyHex, { zip215: false })) return { valid: false };

    const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(message));
    if (isLicensePayload(payload)) return { valid: true, payload };
  } catch {
    return { valid: false };
  }
  return { valid: false };
}

export function isPresetProBuild(): boolean {
  return import.meta.env.VITE_PRESET_PRO === 'true';
}

export function loadStoredLicense(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveStoredLicense(key: string): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, key.trim());
    return true;
  } catch {
    return false;
  }
}

export function clearStoredLicense(): boolean {
  try {
    localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function getLicenseStatus(publicKeyHex = LICENSE_PUBLIC_KEY_HEX): LicenseStatus {
  if (isPresetProBuild()) return { active: true, preset: true };
  const key = loadStoredLicense()?.trim();
  if (key) {
    const result = verifyLicenseKey(key, publicKeyHex);
    if (result.valid) return { active: true, preset: false, key, payload: result.payload };
  }
  return { active: false, preset: false };
}

export function isDocTypeFree(docType: string): boolean {
  return FREE_LIMITS.freeDocTypes.some(type => type === docType);
}
