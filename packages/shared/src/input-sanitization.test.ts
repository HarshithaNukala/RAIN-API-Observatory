import { describe, expect, it } from 'vitest';
import {
  ObjectIdHexSchema,
  UuidSchema,
  findUnsafePayloadIssue,
  isSafeInternalRedirectPath,
  stripControlChars,
} from './input-sanitization.js';

describe('input-sanitization', () => {
  it('flags MongoDB operator keys while allowing normal string payloads', () => {
    expect(findUnsafePayloadIssue({ filter: { $ne: '' } })).toEqual({
      path: 'filter.$ne',
      reason: 'NOSQL_OPERATOR',
    });
    expect(
      findUnsafePayloadIssue({
        name: "O'Reilly Health Check",
        requestBody: '{"$schema":"https://json-schema.org/draft/2020-12/schema"}',
      }),
    ).toBeNull();
  });

  it('flags prototype pollution and null bytes', () => {
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    expect(findUnsafePayloadIssue(protoPayload)).toEqual({
      path: '__proto__',
      reason: 'PROTOTYPE_POLLUTION',
    });
    expect(findUnsafePayloadIssue({ query: 'hello\u0000world' })).toEqual({
      path: 'query',
      reason: 'NULL_BYTE',
    });
  });

  it('caps deep recursive nesting', () => {
    let nested: Record<string, unknown> = { ok: 1 };
    for (let i = 0; i < 25; i++) nested = { next: nested };
    expect(findUnsafePayloadIssue(nested)?.reason).toBe('MAX_DEPTH_EXCEEDED');
  });

  it('strips control characters without corrupting valid Unicode text', () => {
    expect(stripControlChars('API\u0000 Status\u0007 — Café\nline 2')).toBe(
      'API Status — Café\nline 2',
    );
  });

  it('validates canonical UUID and 24-hex ObjectIds', () => {
    expect(UuidSchema.parse('550E8400-E29B-41D4-A716-446655440000')).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    );
    expect(() => UuidSchema.parse("1' OR '1'='1")).toThrow();
    expect(ObjectIdHexSchema.parse('65F1A2B3C4D5E6F7A8B9C0D1')).toBe('65f1a2b3c4d5e6f7a8b9c0d1');
    expect(() => ObjectIdHexSchema.parse('not-an-objectid')).toThrow();
  });

  it('validates safe internal redirect paths and blocks protocol/open redirects', () => {
    expect(isSafeInternalRedirectPath('/app/monitors')).toBe(true);
    expect(isSafeInternalRedirectPath('//evil.example')).toBe(false);
    expect(isSafeInternalRedirectPath('https://evil.example')).toBe(false);
    expect(isSafeInternalRedirectPath('/app\nHeader-Inject')).toBe(false);
  });
});
