/**
 * Ethic-Net — previous review round visibility tests.
 */

import { jest } from '@jest/globals'

const prismaMock = {
  submission: {
    findFirst: jest.fn(),
  },
  institutionSetting: {
    findUnique: jest.fn(),
  },
}

const rolesMock = {
  getRequestRole: jest.fn(),
  hasAnyRole: jest.fn(),
}

const coiServiceMock = {
  buildReviewerConflictExclusion: jest.fn(),
}

const statusServiceMock = {
  getNonTerminalCodes: jest.fn(),
}

const reviewRoundServiceMock = {
  openNextRound: jest.fn(),
  getPreviousRound: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/utils/roles.js', () => rolesMock)
jest.unstable_mockModule('../src/services/coi.service.js', () => coiServiceMock)
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)
jest.unstable_mockModule('../src/services/review-round.service.js', () => reviewRoundServiceMock)

const { previousRound } = await import('../src/controllers/submissions.controller.js')

/**
 * Creates a reviewer request context for previous-round reads.
 * @returns {{ req: any, res: any, next: jest.Mock }}
 */
function makeContext() {
  rolesMock.getRequestRole.mockReturnValue('REVIEWER')
  const req = {
    params: { id: 'sub-secret' },
    user: { id: 'rev-other', roles: ['REVIEWER'], activeRole: 'REVIEWER' },
  }
  const res = { json: jest.fn() }
  const next = jest.fn()
  return { req, res, next }
}

describe('submissions.controller previousRound visibility', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false' })
    statusServiceMock.getNonTerminalCodes.mockResolvedValue(['SUBMITTED', 'IN_REVIEW'])
    coiServiceMock.buildReviewerConflictExclusion.mockResolvedValue({
      blockAll: false,
      submissionIds: [],
      userIds: [],
      departments: [],
    })
  })

  test('does not load previous round for an inaccessible reviewer submission', async () => {
    prismaMock.submission.findFirst.mockResolvedValue(null)

    const { req, res, next } = makeContext()
    await previousRound(req, res, next)

    expect(reviewRoundServiceMock.getPreviousRound).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('loads previous round using resolved submission id after visibility passes', async () => {
    prismaMock.submission.findFirst.mockResolvedValue({ id: 'sub-visible' })
    reviewRoundServiceMock.getPreviousRound.mockResolvedValue({ id: 'round-1' })

    const { req, res, next } = makeContext()
    await previousRound(req, res, next)

    expect(reviewRoundServiceMock.getPreviousRound).toHaveBeenCalledWith('sub-visible')
    expect(res.json).toHaveBeenCalledWith({ data: { id: 'round-1' } })
    expect(next).not.toHaveBeenCalled()
  })
})
