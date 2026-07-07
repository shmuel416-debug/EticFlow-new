/**
 * Ethic-Net — Documents Controller
 * Handles file upload, listing, download, and deletion for submission documents.
 *
 * Endpoints:
 *   POST   /api/documents/submissions/:subId        — upload file(s)
 *   GET    /api/documents/submissions/:subId        — list documents for submission
 *   GET    /api/documents/:id/preview               — stream file inline to client
 *   GET    /api/documents/:id/download              — stream file to client
 *   DELETE /api/documents/:id                       — soft-delete document
 */

import prisma   from '../config/database.js'
import { AppError } from '../utils/errors.js'
import { validateFile, saveFile, deleteFile, resolvePath } from '../services/storage.service.js'
import { can as canByStatusPermission } from '../services/status.service.js'
import { getRequestRole, hasAnyRole } from '../utils/roles.js'
import { roleFilter } from './submissions.controller.js'
import path     from 'path'
import fs       from 'fs'
import { randomUUID } from 'crypto'

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────

/**
 * Returns true when the user may access the submission documents.
 * Reviewers may access uploads on assigned submissions or peer-visible submissions.
 * @param {{ id: string, activeRole?: string }} user
 * @param {object} submission - Prisma submission record
 * @returns {Promise<boolean>}
 */
async function canAccess(user, submission) {
  const activeRole = user.activeRole ?? 'RESEARCHER'
  if (hasAnyRole(user, 'SECRETARY', 'CHAIRMAN', 'ADMIN')) return true
  if (activeRole === 'RESEARCHER') return submission.authorId === user.id
  if (activeRole === 'REVIEWER') {
    if (submission.reviewerId === user.id || submission.secondaryReviewerId === user.id) {
      return true
    }
    const where = await roleFilter(user, 'REVIEWER', { id: submission.id })
    const visible = await prisma.submission.findFirst({ where, select: { id: true } })
    return Boolean(visible)
  }
  return false
}

/**
 * Returns true when the user may upload/delete documents for the submission.
 * Researchers may only modify their own, and only while not yet final.
 * @param {{ id: string, role: string }} user
 * @param {object} submission
 * @returns {boolean}
 */
async function canWrite(user, submission) {
  const activeRole = user.activeRole ?? 'RESEARCHER'
  if (hasAnyRole(user, 'SECRETARY', 'ADMIN')) return true
  if (activeRole === 'RESEARCHER') {
    const allowed = await canByStatusPermission('UPLOAD_DOC', submission.status, activeRole)
    return submission.authorId === user.id && allowed
  }
  return false
}

/**
 * Sanitizes an uploaded filename: strips path traversal, keeps extension.
 * @param {string} originalName
 * @returns {string}
 */
function sanitizeName(originalName) {
  const base = path.basename(originalName)
  return base.replace(/[^a-zA-Z0-9א-תёА-я._\- ]/g, '_').slice(0, 200)
}

/**
 * Builds a unique storage filename while preserving the display extension.
 * @param {string} filename
 * @returns {string}
 */
function buildStoredFilename(filename) {
  const ext = path.extname(filename)
  const base = path.basename(filename, ext).slice(0, 80) || 'document'
  return `${base}-${randomUUID()}${ext}`
}

/**
 * Returns true when the active role may read committee protocol documents.
 * @param {{ activeRole?: string }} user
 * @returns {boolean}
 */
function canAccessProtocolDocument(user) {
  return ['SECRETARY', 'CHAIRMAN', 'ADMIN'].includes(user.activeRole ?? 'RESEARCHER')
}

/**
 * Resolves and validates document access for current user.
 * @param {import('express').Request} req
 * @param {string} id
 * @returns {Promise<{doc: object, absPath: string}>}
 */
async function resolveDocumentForRead(req, id) {
  const doc = await prisma.document.findUnique({
    where:   { id },
    include: { submission: true, protocol: { select: { id: true, isActive: true } } },
  })

  if (!doc || !doc.isActive) {
    throw new AppError('Document not found', 'NOT_FOUND', 404)
  }
  if (doc.submission && !(await canAccess(req.user, doc.submission))) {
    throw new AppError('Forbidden', 'FORBIDDEN', 403)
  }
  if (doc.protocol && (!doc.protocol.isActive || !canAccessProtocolDocument(req.user))) {
    throw new AppError('Forbidden', 'FORBIDDEN', 403)
  }
  if (!doc.submission && !doc.protocol) {
    throw new AppError('Forbidden', 'FORBIDDEN', 403)
  }

  const absPath = resolvePath(doc.storagePath)
  if (!fs.existsSync(absPath)) {
    throw new AppError('File not found on storage', 'FILE_MISSING', 404)
  }

  return { doc, absPath }
}

// ─────────────────────────────────────────────
// UPLOAD
// ─────────────────────────────────────────────

/**
 * Uploads one or more files to a submission.
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {Function} next
 */
export async function upload(req, res, next) {
  try {
    req.user.activeRole = getRequestRole(req)
    const { subId } = req.params
    const files     = req.files   // multer array field "files"

    if (!files || files.length === 0) {
      throw new AppError('No files provided', 'NO_FILES', 400)
    }

    const submission = await prisma.submission.findUnique({ where: { id: subId } })
    if (!submission || !submission.isActive) {
      throw new AppError('Submission not found', 'NOT_FOUND', 404)
    }
    if (!(await canWrite(req.user, submission))) {
      throw new AppError('Forbidden', 'FORBIDDEN', 403)
    }

    const saved = []

    for (const file of files) {
      // Validate MIME + magic bytes + size
      const validation = validateFile(file)
      if (!validation.valid) {
        throw new AppError(`Invalid file "${file.originalname}": ${validation.reason}`, validation.reason, 400)
      }

      const filename    = sanitizeName(file.originalname)
      const storagePath = await saveFile(subId, buildStoredFilename(filename), file.buffer)

      const doc = await prisma.document.create({
        data: {
          filename,
          originalName: file.originalname.slice(0, 500),
          mimeType:     file.mimetype,
          sizeBytes:    file.size,
          storagePath,
          source:       'UPLOADED',
          submissionId: subId,
          uploadedById: req.user.id,
        },
      })

      saved.push(doc)
    }

    res.status(201).json({ data: saved })
  } catch (err) {
    next(err)
  }
}

// ─────────────────────────────────────────────
// LIST
// ─────────────────────────────────────────────

/**
 * Lists all active documents for a submission.
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {Function} next
 */
export async function list(req, res, next) {
  try {
    req.user.activeRole = getRequestRole(req)
    const { subId } = req.params

    const submission = await prisma.submission.findUnique({ where: { id: subId } })
    if (!submission || !submission.isActive) {
      throw new AppError('Submission not found', 'NOT_FOUND', 404)
    }
    if (!(await canAccess(req.user, submission))) {
      throw new AppError('Forbidden', 'FORBIDDEN', 403)
    }

    const docs = await prisma.document.findMany({
      where:   { submissionId: subId, isActive: true, source: 'UPLOADED' },
      orderBy: { createdAt: 'asc' },
      include: {
        uploadedBy: { select: { id: true, fullName: true, email: true } },
      },
    })

    res.json({ data: docs })
  } catch (err) {
    next(err)
  }
}

// ─────────────────────────────────────────────
// DOWNLOAD
// ─────────────────────────────────────────────

/**
 * Streams a file inline for browser preview.
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {Function} next
 */
export async function preview(req, res, next) {
  try {
    req.user.activeRole = getRequestRole(req)
    const { id } = req.params
    const { doc, absPath } = await resolveDocumentForRead(req, id)

    res.setHeader('Content-Type', doc.mimeType)
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(doc.originalName)}"`)
    res.setHeader('Content-Length', doc.sizeBytes)
    res.setHeader('X-Content-Type-Options', 'nosniff')

    const stream = fs.createReadStream(absPath)
    stream.on('error', (streamErr) => next(streamErr))
    stream.pipe(res)
  } catch (err) {
    next(err)
  }
}

/**
 * Streams a file to the client for download.
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {Function} next
 */
export async function download(req, res, next) {
  try {
    req.user.activeRole = getRequestRole(req)
    const { id } = req.params
    const { doc, absPath } = await resolveDocumentForRead(req, id)

    res.setHeader('Content-Type',        doc.mimeType)
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.originalName)}"`)
    res.setHeader('Content-Length',      doc.sizeBytes)

    const stream = fs.createReadStream(absPath)
    stream.on('error', (streamErr) => next(streamErr))
    stream.pipe(res)
  } catch (err) {
    next(err)
  }
}

// ─────────────────────────────────────────────
// DELETE
// ─────────────────────────────────────────────

/**
 * Soft-deletes a document record and removes the file from storage.
 * @param {import('express').Request}  req
 * @param {import('express').Response} res
 * @param {Function} next
 */
export async function remove(req, res, next) {
  try {
    req.user.activeRole = getRequestRole(req)
    const { id } = req.params

    const doc = await prisma.document.findUnique({
      where:   { id },
      include: { submission: true },
    })

    if (!doc || !doc.isActive) {
      throw new AppError('Document not found', 'NOT_FOUND', 404)
    }
    if (doc.source === 'GENERATED') {
      throw new AppError('Generated documents are immutable', 'FORBIDDEN', 403)
    }
    if (doc.submission && !(await canWrite(req.user, doc.submission))) {
      throw new AppError('Forbidden', 'FORBIDDEN', 403)
    }

    // Soft-delete in DB
    await prisma.document.update({
      where: { id },
      data:  { isActive: false },
    })

    // Remove physical file (fire-and-forget, already ignores missing)
    await deleteFile(doc.storagePath)

    res.json({ success: true })
  } catch (err) {
    next(err)
  }
}
