/**
 * Pure phone & SMS OTP normalization/validation helpers shared by LoginPage and tests.
 */

export function normalizeChinaPhone(raw: string): string | null {
  const cleaned = raw.replace(/[\s\-()]/g, '');
  let digits = cleaned;
  if (digits.startsWith('+86')) {
    digits = digits.slice(3);
  } else if (digits.length === 13 && digits.startsWith('86')) {
    digits = digits.slice(2);
  }
  if (!/^1[3-9]\d{9}$/.test(digits)) {
    return null;
  }
  return digits;
}

export function isValidChinaPhone(raw: string): boolean {
  return normalizeChinaPhone(raw) !== null;
}

export function normalizeOtpCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6);
}

export function isValidOtpCode(raw: string): boolean {
  return /^\d{6}$/.test(raw.trim());
}
