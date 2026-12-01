import { describe, expect, it } from 'vitest';
import { loginSchema, registerSchema, validateForm } from './schemas';

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(entries)) data.set(k, v);
  return data;
};

describe('validateForm', () => {
  it('returns parsed data for valid input', () => {
    expect(validateForm(loginSchema, form({ email: 'a@b.co', password: 'x' }))).toEqual({
      data: { email: 'a@b.co', password: 'x' },
    });
  });

  it('returns one message per invalid field', () => {
    const { errors } = validateForm(loginSchema, form({ email: 'nope', password: '' }));
    expect(errors).toEqual({
      email: 'Enter a valid email address',
      password: 'Enter your password',
    });
  });

  it('flags mismatched password confirmation on the confirm field', () => {
    const { errors } = validateForm(
      registerSchema,
      form({ email: 'a@b.co', password: 'long-enough', confirmPassword: 'different!' }),
    );
    expect(errors).toEqual({ confirmPassword: 'Passwords do not match' });
  });

  it('enforces the minimum password length on registration', () => {
    const { errors } = validateForm(
      registerSchema,
      form({ email: 'a@b.co', password: 'short', confirmPassword: 'short' }),
    );
    expect(errors?.password).toMatch(/at least 8/);
  });

  it('normalizes email case/surrounding spaces while preserving passwords and rejecting null bytes', () => {
    expect(
      validateForm(loginSchema, form({ email: '  User@Example.COM ', password: ' p@ss ' })),
    ).toEqual({
      data: { email: 'user@example.com', password: ' p@ss ' },
    });

    const nul = validateForm(
      loginSchema,
      form({ email: 'user\u0000@example.com', password: 'secret' }),
    );
    expect(nul.errors?.email).toBeTruthy();

    const oversized = validateForm(
      loginSchema,
      form({ email: `${'a'.repeat(250)}@b.co`, password: 'secret' }),
    );
    expect(oversized.errors?.email).toMatch(/too long/i);

    const sqliEmail = validateForm(loginSchema, form({ email: "' OR 1=1 --", password: 'secret' }));
    expect(sqliEmail.errors?.email).toBe('Enter a valid email address');
  });
});
