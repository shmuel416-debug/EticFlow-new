/**
 * Ethic-Net — document access and storage regression tests.
 */

import { jest } from '@jest/globals'

const prismaMock = {
  document: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  submission: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  },
  institutionSetting: {
    findUnique: jest.fn(),
  },
}

const storageMock = {
  validateFile: jest.fn(),
  saveFile: jest.fn(),
  deleteFile: jest.fn(),
  resolvePath: jest.fn(),
}

const statusServiceMock = {
  can: jest.fn(),
  getNonTerminalCodes: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/services/storage.service.js', () => storageMock)
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)

const { preview, upload } = await import('../src/controllers/documents.controller.js')

/**
 * Builds a minimal Express response double.
 * @returns {object}
 */
function makeResponse() {
  return {
    setHeader: jest.fn(),
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  }
}

describe('documents.controller access and storage', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false' })
    storageMock.validateFile.mockReturnValue({ valid: true })
    statusServiceMock.can.mockResolvedValue(true)
  })

  test('denies protocol-generated document preview to researcher role', async () => {
    prismaMock.document.findUnique.mockResolvedValue({
      id: 'doc-1',
      isActive: true,
      submission: null,
      protocol: { id: 'protocol-1' },
      storagePath: 'generated/protocol/protocol-1.pdf',
    })
    const req = {
      params: { id: 'doc-1' },
      user: { id: 'researcher-1', roles: ['RESEARCHER'], activeRole: 'RESEARCHER' },
    }
    const res = makeResponse()
    const next = jest.fn()

    await preview(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('FORBIDDEN')
    expect(storageMock.resolvePath).not.toHaveBeenCalled()
    expect(res.setHeader).not.toHaveBeenCalled()
  })

  test('uses unique storage filenames for duplicate uploaded originals', async () => {
    prismaMock.submission.findUnique.mockResolvedValue({
      id: 'sub-1',
      authorId: 'researcher-1',
      status: 'DRAFT',
      isActive: true,
    })
    storageMock.saveFile.mockImplementation(async (subId, filename) => `uploads/submissions/${subId}/${filename}`)
    prismaMock.document.create.mockImplementation(async ({ data }) => data)
    const file = {
      originalname: 'protocol.pdf',
      mimetype: 'application/pdf',
      size: 128,
      buffer: Buffer.from('%PDF-1.4'),
    }
    const req = {
      params: { subId: 'sub-1' },
      files: [file, file],
      user: { id: 'researcher-1', roles: ['RESEARCHER'], activeRole: 'RESEARCHER' },
    }
    const res = makeResponse()
    const next = jest.fn()

    await upload(req, res, next)

    const firstName = storageMock.saveFile.mock.calls[0][1]
    const secondName = storageMock.saveFile.mock.calls[1][1]
    expect(firstName).toMatch(/protocol\.pdf$/)
    expect(secondName).toMatch(/protocol\.pdf$/)
    expect(firstName).not.toBe(secondName)
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(201)
  })
})
