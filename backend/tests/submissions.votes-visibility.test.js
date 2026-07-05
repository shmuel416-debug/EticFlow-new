/**
 * Ethic-Net — committee vote visibility regression tests
 */

import { jest } from '@jest/globals'

const prismaMock = {
  submission: {
    findFirst: jest.fn(),
  },
  institutionSetting: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
  },
  submissionVote: {
    findMany: jest.fn(),
    upsert: jest.fn(),
  },
  meetingAgendaItem: {
    findFirst: jest.fn(),
  },
  meetingAttendee: {
    findFirst: jest.fn(),
  },
}

const rolesMock = {
  getRequestRole: jest.fn(),
}

const submissionVisibilityServiceMock = {
  roleFilter: jest.fn(),
}

const statusServiceMock = {
  can: jest.fn(),
  getAllowedTransitions: jest.fn(),
}

const notificationServiceMock = {
  notifyStatusChange: jest.fn(),
}

const slaServiceMock = {
  setDueDates: jest.fn(),
}

const coiServiceMock = {
  hasConflict: jest.fn(),
}

const reviewerChecklistServiceMock = {
  getOrCreateReview: jest.fn(),
}

const reviewRoundServiceMock = {
  ensureCurrentRound: jest.fn(),
  closeCurrentRound: jest.fn(),
  openNextRound: jest.fn(),
}

const pdfServiceMock = {
  generateApprovalLetter: jest.fn(),
  generateRejectionLetter: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/utils/roles.js', () => rolesMock)
jest.unstable_mockModule('../src/services/submissionVisibility.service.js', () => submissionVisibilityServiceMock)
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)
jest.unstable_mockModule('../src/services/notification.service.js', () => notificationServiceMock)
jest.unstable_mockModule('../src/services/sla.service.js', () => slaServiceMock)
jest.unstable_mockModule('../src/services/coi.service.js', () => coiServiceMock)
jest.unstable_mockModule('../src/services/reviewerChecklist.service.js', () => reviewerChecklistServiceMock)
jest.unstable_mockModule('../src/services/review-round.service.js', () => reviewRoundServiceMock)
jest.unstable_mockModule('../src/services/pdf.service.js', () => pdfServiceMock)

const { getVotes, recordVote } = await import('../src/controllers/submissions.status.controller.js')

/**
 * Creates a reviewer request context.
 * @param {object} [overrides={}]
 * @returns {{ req: object, res: object, next: jest.Mock }}
 */
function makeReviewerContext(overrides = {}) {
  rolesMock.getRequestRole.mockReturnValue('REVIEWER')
  const req = {
    params: { id: 'sub-private' },
    body: {},
    user: { id: 'rev-1', roles: ['REVIEWER'] },
    ...overrides,
  }
  const res = { json: jest.fn(), status: jest.fn().mockReturnThis(), locals: {} }
  const next = jest.fn()
  return { req, res, next }
}

describe('submissions.status.controller vote visibility', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prismaMock.submission.findFirst.mockResolvedValue(null)
    prismaMock.institutionSetting.findMany.mockResolvedValue([])
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false', isActive: true })
    prismaMock.submissionVote.findMany.mockResolvedValue([])
    submissionVisibilityServiceMock.roleFilter.mockResolvedValue({
      isActive: true,
      id: 'sub-private',
      OR: [{ reviewerId: 'rev-1' }, { secondaryReviewerId: 'rev-1' }],
    })
  })

  test('blocks vote list when reviewer cannot access submission', async () => {
    const { req, res, next } = makeReviewerContext()
    await getVotes(req, res, next)

    expect(submissionVisibilityServiceMock.roleFilter).toHaveBeenCalledWith(
      req.user,
      'REVIEWER',
      { id: 'sub-private' }
    )
    expect(prismaMock.submissionVote.findMany).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('blocks vote write when reviewer cannot access submission', async () => {
    const { req, res, next } = makeReviewerContext({
      body: { decision: 'APPROVED', note: 'Looks acceptable.' },
    })
    await recordVote(req, res, next)

    expect(submissionVisibilityServiceMock.roleFilter).toHaveBeenCalledWith(
      req.user,
      'REVIEWER',
      { id: 'sub-private' }
    )
    expect(prismaMock.submissionVote.upsert).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.status).not.toHaveBeenCalled()
  })
})
