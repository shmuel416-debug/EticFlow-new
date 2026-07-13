/**
 * Ethic-Net — JSON body parser tests
 * Verifies route-specific JSON limits and payload-too-large error normalization.
 */

import { jest } from '@jest/globals'
import { errorHandler } from '../src/middleware/error.js'
import { usesWorkflowJsonLimit } from '../src/middleware/jsonBodyParser.js'

/**
 * Builds a minimal Express-like request for parser limit selection.
 * @param {string} method - HTTP method.
 * @param {string} originalUrl - Request URL.
 * @returns {object} Request-like object.
 */
function makeRequest(method, originalUrl) {
  return { method, originalUrl }
}

/**
 * Builds a minimal Express-like response for error handler tests.
 * @returns {{ res: object, status: jest.Mock, json: jest.Mock }} Response mocks.
 */
function makeResponse() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  }
  return { res, status: res.status, json: res.json }
}

describe('json body parser limits', () => {
  test('uses larger limit for persisted workflow JSON documents', () => {
    expect(usesWorkflowJsonLimit(makeRequest('POST', '/api/submissions'))).toBe(true)
    expect(usesWorkflowJsonLimit(makeRequest('PUT', '/api/forms/form-1'))).toBe(true)
    expect(usesWorkflowJsonLimit(makeRequest('PATCH', '/api/protocols/proto-1'))).toBe(true)
  })

  test('keeps default limit for read and non-document endpoints', () => {
    expect(usesWorkflowJsonLimit(makeRequest('GET', '/api/submissions/sub-1'))).toBe(false)
    expect(usesWorkflowJsonLimit(makeRequest('POST', '/api/auth/login'))).toBe(false)
    expect(usesWorkflowJsonLimit(makeRequest('PUT', '/api/users/user-1'))).toBe(false)
  })
})

describe('payload size error handling', () => {
  test('returns standard 413 error for body-parser limit failures', () => {
    const { res, status, json } = makeResponse()
    const req = { requestId: 'req-1', originalUrl: '/api/submissions', method: 'POST' }

    errorHandler({ type: 'entity.too.large', status: 413 }, req, res, jest.fn())

    expect(status).toHaveBeenCalledWith(413)
    expect(json).toHaveBeenCalledWith({
      error: 'Request body exceeds size limit',
      code: 'PAYLOAD_TOO_LARGE',
    })
  })
})
