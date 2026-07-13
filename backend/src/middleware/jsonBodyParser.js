/**
 * Ethic-Net — JSON Body Parser Middleware
 * Applies conservative default JSON limits while preserving larger workflow document saves.
 */

import express from 'express'

const DEFAULT_JSON_LIMIT = '1mb'
const WORKFLOW_JSON_LIMIT = '10mb'
const WORKFLOW_JSON_PATHS = [
  /^\/api\/forms(?:\/|$)/,
  /^\/api\/protocols(?:\/|$)/,
  /^\/api\/submissions(?:\/|$)/,
]
const JSON_DOCUMENT_METHODS = new Set(['PATCH', 'POST', 'PUT'])

const defaultJsonParser = express.json({ limit: DEFAULT_JSON_LIMIT })
const workflowJsonParser = express.json({ limit: WORKFLOW_JSON_LIMIT })

/**
 * Determines whether a request can carry a persisted JSON workflow document.
 * @param {import('express').Request} req - Express request.
 * @returns {boolean} True when the request needs the larger JSON body allowance.
 */
export function usesWorkflowJsonLimit(req) {
  if (!JSON_DOCUMENT_METHODS.has(req.method)) return false
  const path = req.originalUrl?.split('?')[0] || req.path || ''
  return WORKFLOW_JSON_PATHS.some((pattern) => pattern.test(path))
}

/**
 * Parses JSON bodies with route-specific size limits.
 * @param {import('express').Request} req - Express request.
 * @param {import('express').Response} res - Express response.
 * @param {import('express').NextFunction} next - Express next callback.
 * @returns {void}
 */
export function jsonBodyParser(req, res, next) {
  const parser = usesWorkflowJsonLimit(req) ? workflowJsonParser : defaultJsonParser
  parser(req, res, next)
}
