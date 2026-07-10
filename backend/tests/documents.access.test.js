/**
 * Ethic-Net — document access and storage safety tests.
 */

import { jest } from '@jest/globals'

const prismaMock = {
  document: {
    findUnique: jest.fn(),
    create: jest.fn(),
  },
  institutionSetting: {
    findUnique: jest.fn(),
  },
  submission: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  },
}

const storageServiceMock = {
  validateFile: jest.fn(),
  saveFile: jest.fn(),
  deleteFile: jest.fn(),
  resolvePath: jest.fn(),
}

const statusServiceMock = {
  can: jest.fn(),
  getNonTerminalCodes: jest.fn(),
}

const coiServiceMock = {
  buildReviewerConflictExclusion: jest.fn(),
}

const fileStreamMock = {
  on: jest.fn(() => fileStreamMock),
  pipe: jest.fn(),
}

const fsMock = {
  existsSync: jest.fn(),
  createReadStream: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/services/storage.service.js', () => storageServiceMock)
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)
jest.unstable_mockModule('../src/services/coi.service.js', () => coiServiceMock)
jest.unstable_mockModule('fs', () => ({
  default: fsMock,
  ...fsMock,
}))

const { preview, upload } = await import('../src/controllers/documents.controller.js')

/**
 * Builds a preview request context.
 * @param {object} user
 * @returns {{ req: any, res: any, next: jest.Mock }}
 */
function makePreviewContext(user) {
  const req = { params: { id: 'doc-1' }, user }
  const res = { setHeader: jest.fn() }
  const next = jest.fn()
  return { req, res, next }
}

/**
 * Builds an upload request context with duplicate filenames.
 * @returns {{ req: any, res: any, next: jest.Mock }}
 */
function makeUploadContext() {
  const file = {
    originalname: 'protocol.pdf',
    mimetype: 'application/pdf',
    size: 4,
    buffer: Buffer.from('%PDF'),
  }
  const req = {
    params: { subId: 'sub-1' },
    files: [file, { ...file }],
    user: { id: 'researcher-1', roles: ['RESEARCHER'], activeRole: 'RESEARCHER' },
  }
  const res = { status: jest.fn(() => res), json: jest.fn() }
  const next = jest.fn()
  return { req, res, next }
}

describe('documents controller access and storage safety', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    storageServiceMock.resolvePath.mockReturnValue('/tmp/protocol.pdf')
    storageServiceMock.validateFile.mockReturnValue({ valid: true })
    storageServiceMock.saveFile.mockImplementation(async (subId, filename) => `submissions/${subId}/${filename}`)
    statusServiceMock.can.mockResolvedValue(true)
    statusServiceMock.getNonTerminalCodes.mockResolvedValue(['SUBMITTED', 'IN_REVIEW'])
    coiServiceMock.buildReviewerConflictExclusion.mockResolvedValue({
      blockAll: false,
      submissionIds: [],
      userIds: [],
      departments: [],
    })
    fsMock.existsSync.mockReturnValue(true)
    fsMock.createReadStream.mockReturnValue(fileStreamMock)
    prismaMock.submission.findUnique.mockResolvedValue({
      id: 'sub-1',
      authorId: 'researcher-1',
      status: 'DRAFT',
      isActive: true,
    })
    prismaMock.document.create.mockImplementation(async ({ data }) => ({ id: 'doc-new', ...data }))
  })

  test('blocks researchers from previewing generated protocol documents', async () => {
    prismaMock.document.findUnique.mockResolvedValue({
      id: 'doc-1',
      isActive: true,
      source: 'GENERATED',
      originalName: 'protocol.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      storagePath: 'generated/protocols/protocol.pdf',
      submission: null,
      protocol: { id: 'protocol-1' },
    })

    const { req, res, next } = makePreviewContext({
      id: 'researcher-1',
      roles: ['RESEARCHER'],
      activeRole: 'RESEARCHER',
    })
    await preview(req, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('FORBIDDEN')
    expect(res.setHeader).not.toHaveBeenCalled()
    expect(fsMock.createReadStream).not.toHaveBeenCalled()
  })

  test('allows staff to preview generated protocol documents', async () => {
    prismaMock.document.findUnique.mockResolvedValue({
      id: 'doc-1',
      isActive: true,
      source: 'GENERATED',
      originalName: 'protocol.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 100,
      storagePath: 'generated/protocols/protocol.pdf',
      submission: null,
      protocol: { id: 'protocol-1' },
    })

    const { req, res, next } = makePreviewContext({
      id: 'secretary-1',
      roles: ['SECRETARY'],
      activeRole: 'SECRETARY',
    })
    await preview(req, res, next)

    expect(next).not.toHaveBeenCalled()
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf')
    expect(fileStreamMock.pipe).toHaveBeenCalledWith(res)
  })

  test('stores duplicate upload filenames under unique paths', async () => {
    const { req, res, next } = makeUploadContext()
    await upload(req, res, next)

    const savedNames = storageServiceMock.saveFile.mock.calls.map((call) => call[1])
    expect(savedNames).toHaveLength(2)
    expect(savedNames[0]).not.toBe(savedNames[1])
    expect(savedNames[0]).toMatch(/^[0-9a-f-]+-protocol\.pdf$/)
    expect(savedNames[1]).toMatch(/^[0-9a-f-]+-protocol\.pdf$/)
    expect(res.json).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ originalName: 'protocol.pdf' }),
      ]),
    })
    expect(next).not.toHaveBeenCalled()
  })
})
