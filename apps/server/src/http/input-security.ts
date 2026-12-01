import {
  INPUT_SECURITY_LIMITS,
  findUnsafePayloadIssue,
  hasControlCharacters,
  hasNullByte,
} from '@rain/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../errors.js';

function validationFailure(path: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', [{ path, message }]);
}

function validateQuery(query: Record<string, unknown>): void {
  const keys = Object.keys(query);
  if (keys.length > INPUT_SECURITY_LIMITS.maxQueryParams) {
    throw validationFailure(
      'query',
      `Too many query parameters (maximum ${INPUT_SECURITY_LIMITS.maxQueryParams})`,
    );
  }
  const issue = findUnsafePayloadIssue(query);
  if (issue) {
    throw validationFailure(
      `query.${issue.path}`,
      'Unsafe query parameter structure is not allowed',
    );
  }
  for (const [key, raw] of Object.entries(query)) {
    if (key.includes('$') || key.includes('[') || key.includes(']')) {
      throw validationFailure(`query.${key}`, 'Bracketed or operator query keys are not allowed');
    }
    if (typeof raw !== 'string') {
      throw validationFailure(`query.${key}`, 'Query parameter must be a scalar string');
    }
    if (raw.length > INPUT_SECURITY_LIMITS.maxQueryValueLength) {
      throw validationFailure(
        `query.${key}`,
        `Query parameter exceeds ${INPUT_SECURITY_LIMITS.maxQueryValueLength} characters`,
      );
    }
    if (hasControlCharacters(raw)) {
      throw validationFailure(`query.${key}`, 'Query parameter contains invalid control bytes');
    }
  }
}

function validateParams(params: Record<string, unknown>): void {
  for (const [key, raw] of Object.entries(params)) {
    if (typeof raw === 'string' && (hasNullByte(raw) || hasControlCharacters(raw))) {
      throw validationFailure(`params.${key}`, 'Route parameter contains invalid characters');
    }
  }
}

function validateBody(body: unknown): void {
  if (body === undefined || Buffer.isBuffer(body)) return;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw validationFailure('body', 'Request body must be a JSON object');
  }
  const issue = findUnsafePayloadIssue(body);
  if (issue) {
    throw validationFailure(issue.path, `Unsafe request payload (${issue.reason})`);
  }
}

/**
 * Guards every JSON API route against structural injection vectors (MongoDB/NoSQL `$` operators,
 * prototype pollution keys, nested query parameter tampering, NUL bytes, unexpected non-object JSON
 * payloads, and excessive nesting/query parameter counts).
 */
export function inputSecurityMiddleware(): RequestHandler {
  return (req, _res, next) => {
    validateParams(req.params as Record<string, unknown>);
    validateQuery(req.query as Record<string, unknown>);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE') {
      validateBody(req.body);
    }
    next();
  };
}
