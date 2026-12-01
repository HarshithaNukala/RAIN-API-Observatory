import { z } from 'zod';

/** ASCII control characters except tab (\t), newline (\n), carriage return (\r). */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const PROTOTYPE_POLLUTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_NESTING_DEPTH = 20;

export function hasNullByte(value: string): boolean {
  return value.includes('\u0000');
}

export function hasControlCharacters(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}

/**
 * Normalises plain text input by removing unsafe ASCII control characters (including NUL bytes)
 * while preserving normal punctuation, quotes, SQL metacharacters and Unicode untouched.
 */
export function stripControlChars(value: string): string {
  return value.replace(CONTROL_CHARS_RE, '');
}

/** Canonical lowercase UUID parameter validator. */
export const UuidSchema = z.uuid().transform((v) => v.toLowerCase());

/** Canonical 24-hex MongoDB ObjectId validator. */
export const ObjectIdHexSchema = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, 'Invalid identifier format')
  .transform((v) => v.toLowerCase());

export interface UnsafePayloadIssue {
  path: string;
  reason: 'PROTOTYPE_POLLUTION' | 'NOSQL_OPERATOR' | 'NULL_BYTE' | 'MAX_DEPTH_EXCEEDED';
}

/**
 * Recursively inspects decoded JSON payloads and query objects for:
 * - Prototype pollution keys (`__proto__`, `constructor`, `prototype`)
 * - MongoDB / NoSQL query operator injection keys (`$ne`, `$gt`, `$where`, `$regex`, etc.)
 * - Null bytes in strings or object keys
 * - Unbounded object/array nesting depth (DoS protection)
 *
 * Notice this inspects object structure and key names rather than stripping string values like
 * apostrophes or JSON strings in monitor request bodies, preserving legitimate user data.
 */
export const INPUT_SECURITY_LIMITS = {
  maxJsonDepth: 20,
  maxQueryParams: 25,
  maxQueryValueLength: 512,
  maxSearchQueryLength: 200,
} as const;

/** Validates internal redirect targets against open-redirect and protocol injection. */
export function isSafeInternalRedirectPath(target: string): boolean {
  if (!target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) {
    return false;
  }
  return !hasControlCharacters(target) && !/[\r\n\t]/.test(target);
}

/**
 * Serializes JSON safely for embedding inside an HTML `<script>` tag during SSR, escaping
 * characters that could break out of `<script>` (`</script>`, `<!--`, Unicode line separators).
 */
export function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

export function findUnsafePayloadIssue(
  value: unknown,
  path = '',
  depth = 0,
  seen = new WeakSet<object>(),
): UnsafePayloadIssue | null {
  if (depth > MAX_NESTING_DEPTH) {
    return { path: path || '(root)', reason: 'MAX_DEPTH_EXCEEDED' };
  }
  if (typeof value === 'string') {
    return hasNullByte(value) ? { path: path || '(root)', reason: 'NULL_BYTE' } : null;
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (seen.has(value)) return null;
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const issue = findUnsafePayloadIssue(value[i], `${path}[${i}]`, depth + 1, seen);
      if (issue) return issue;
    }
    return null;
  }

  for (const key of Object.keys(value)) {
    const keyPath = path ? `${path}.${key}` : key;
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
      return { path: keyPath, reason: 'PROTOTYPE_POLLUTION' };
    }
    if (hasNullByte(key)) {
      return { path: keyPath, reason: 'NULL_BYTE' };
    }
    if (key.startsWith('$')) {
      return { path: keyPath, reason: 'NOSQL_OPERATOR' };
    }
    const child = (value as Record<string, unknown>)[key];
    const issue = findUnsafePayloadIssue(child, keyPath, depth + 1, seen);
    if (issue) return issue;
  }
  return null;
}
