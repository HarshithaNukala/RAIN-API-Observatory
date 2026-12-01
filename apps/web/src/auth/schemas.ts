import { hasControlCharacters } from '@rain/shared';
import { z } from 'zod';

// Maximum RFC 5321 email length is 254 characters; trim surrounding spaces without corrupting
// valid local-parts, lowercase consistently, and reject embedded ASCII control bytes.
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email address is too long')
  .refine((v) => !hasControlCharacters(v), 'Email contains invalid characters')
  .pipe(z.email('Enter a valid email address'));

// Supabase hashes passwords with bcrypt, which ignores bytes beyond 72.
// Never trim passwords: leading/trailing spaces can be intentional characters.
export const newPasswordSchema = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(72, 'Use at most 72 characters')
  .refine((v) => !v.includes('\u0000'), 'Password contains invalid characters');

export const loginSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(1, 'Enter your password')
    .max(128, 'Password is too long')
    .refine((v) => !v.includes('\u0000'), 'Password contains invalid characters'),
});

export const registerSchema = z
  .object({ email: emailSchema, password: newPasswordSchema, confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z
  .object({ password: newPasswordSchema, confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export type FieldErrors<T> = Partial<Record<keyof T, string>>;

/** Validates FormData against a schema, returning either the data or one message per field. */
export function validateForm<T extends z.ZodType>(
  schema: T,
  form: FormData,
):
  { data: z.infer<T>; errors?: undefined } | { data?: undefined; errors: FieldErrors<z.infer<T>> } {
  const result = schema.safeParse(Object.fromEntries(form));
  if (result.success) return { data: result.data };
  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? '');
    errors[key] ??= issue.message;
  }
  return { errors: errors as FieldErrors<z.infer<T>> };
}
