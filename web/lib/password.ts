// One password policy for every form that sets one (welcome/recovery, «Cambiar mi contraseña», new user from Usuarios).
// Supabase Auth checks it again on the server; this only tells the user what is missing before sending.
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72; // bcrypt ignores bytes past 72

export type PasswordRule = { ok: boolean; label: string };

/** Checklist shown under the field. With `confirm`, it also checks that both fields match. */
export function passwordRules(pw: string, confirm?: string): PasswordRule[] {
  const rules: PasswordRule[] = [
    { ok: pw.length >= PASSWORD_MIN && pw.length <= PASSWORD_MAX, label: `Al menos ${PASSWORD_MIN} caracteres` },
    { ok: /\p{L}/u.test(pw) && /\d/.test(pw), label: 'Letras y números' },
  ];
  if (confirm !== undefined) rules.push({ ok: pw.length > 0 && pw === confirm, label: 'Las dos contraseñas coinciden' });
  return rules;
}

export function passwordOk(pw: string, confirm?: string): boolean {
  return passwordRules(pw, confirm).every((r) => r.ok);
}
