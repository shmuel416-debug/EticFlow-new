/**
 * Ethic-Net — protocol document access regression tests.
 */

import { jest } from '@jest/globals'

const prismaMock = {
  document: {
    findUnique: jest.fn(),
  },
  submission: {
    findFirst: jest.fn(),
  },
  institutionSetting: {
    findUnique: jest.fn(),
  },
}

const storageServiceMock = {
  validateFile: jest.fn(),
  saveFile: jest.fn(),
  deleteFile: jest.fn(),
  resolvePath: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/services/storage.service.js', () => storageServiceMock)

const { preview } = await import('../src/controllers/documents.controller.js')

/**
 * Builds request/response test objects.
 * @param {object} user
 * @returns {{ req: object, res: object, next: jest.Mock }}
 */
function makeContext(user) {
  const req = {
    params: { id: 'doc-protocol-1' },
    user,
  }
  const res = {
    setHeader: jest.fn(),
  }
  const next = jest.fn()
  return { req, res, next }
}

describe('documents.controller protocol document access', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prismaMock.document.findUnique.mockResolvedValue({
      id: 'doc-protocol-1',
      isActive: true,
      submissionId: null,
      submission: null,
      protocolId: 'protocol-1',
      protocol: { id: 'protocol-1', isActive: true },
      storagePath: 'generated/protocols/protocol-1/protocol-he.pdf',
      mimeType: 'application/pdf',
      originalName: 'protocol-he.pdf',
      sizeBytes: 1024,
    })
  })

  test('blocks researchers from previewing protocol-scoped documents', async () => {
    const { req, res, next } = makeContext({
      id: 'researcher-1',
      roles: ['RESEARCHER'],
      activeRole: 'RESEARCHER',
    })

    await preview(req, res, next)

    expect(storageServiceMock.resolvePath).not.toHaveBeenCalled()
    expect(res.setHeader).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('FORBIDDEN')
  })
})
