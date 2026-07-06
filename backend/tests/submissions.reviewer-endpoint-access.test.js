/**
 * Ethic-Net — reviewer-scoped endpoint access regression tests.
 */

import { jest } from '@jest/globals'

const prismaMock = {
  submission: {
    findFirst: jest.fn(),
  },
  submissionVote: {
    findMany: jest.fn(),
    upsert: jest.fn(),
  },
  institutionSetting: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
  },
  meetingAgendaItem: {
    findFirst: jest.fn(),
  },
  meetingAttendee: {
    findFirst: jest.fn(),
  },
}

const statusServiceMock = {
  can: jest.fn(),
  getAllowedTransitions: jest.fn(),
  getNonTerminalCodes: jest.fn(),
  getNotificationType: jest.fn(),
  getSlaPhase: jest.fn(),
}

const coiServiceMock = {
  hasConflict: jest.fn(),
  buildReviewerConflictExclusion: jest.fn(),
}

const reviewRoundServiceMock = {
  ensureCurrentRound: jest.fn(),
  closeCurrentRound: jest.fn(),
  openNextRound: jest.fn(),
  getPreviousRound: jest.fn(),
}

const reviewerChecklistServiceMock = {
  getOrCreateReview: jest.fn(),
  saveDraft: jest.fn(),
  submitReview: jest.fn(),
  listSubmissionReviewsForStaff: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)
jest.unstable_mockModule('../src/services/coi.service.js', () => coiServiceMock)
jest.unstable_mockModule('../src/services/review-round.service.js', () => reviewRoundServiceMock)
jest.unstable_mockModule('../src/services/reviewerChecklist.service.js', () => reviewerChecklistServiceMock)

const { previousRound } = await import('../src/controllers/submissions.controller.js')
const { getVotes, recordVote } = await import('../src/controllers/submissions.status.controller.js')
const { listSubmissionReviews } = await import('../src/controllers/reviewerChecklist.controller.js')

/**
 * Builds a reviewer request context for submission-scoped reads.
 * @returns {{ req: object, res: object, next: jest.Mock }}
 */
function makeReviewerContext() {
  const req = {
    params: { id: 'sub-private' },
    body: { decision: 'APPROVED' },
    user: { id: 'rev-1', roles: ['REVIEWER'], activeRole: 'REVIEWER' },
  }
  const res = {
    json: jest.fn(),
    status: jest.fn().mockReturnThis(),
    locals: {},
  }
  const next = jest.fn()
  return { req, res, next }
}

describe('reviewer-scoped submission endpoints', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prismaMock.submission.findFirst.mockResolvedValue(null)
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false' })
    prismaMock.institutionSetting.findMany.mockResolvedValue([])
    statusServiceMock.getNonTerminalCodes.mockResolvedValue(['SUBMITTED', 'IN_REVIEW'])
    coiServiceMock.buildReviewerConflictExclusion.mockResolvedValue({
      blockAll: false,
      submissionIds: [],
      userIds: ['rev-1'],
      departments: [],
    })
    coiServiceMock.hasConflict.mockResolvedValue({ conflict: false, reasons: [] })
  })

  test('hides committee votes from reviewers without submission visibility', async () => {
    const { req, res, next } = makeReviewerContext()

    await getVotes(req, res, next)

    expect(prismaMock.submission.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'sub-private',
        isActive: true,
        OR: [{ reviewerId: 'rev-1' }, { secondaryReviewerId: 'rev-1' }],
      }),
    }))
    expect(prismaMock.submissionVote.findMany).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('blocks vote writes from reviewers without submission visibility', async () => {
    const { req, res, next } = makeReviewerContext()

    await recordVote(req, res, next)

    expect(prismaMock.submissionVote.upsert).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.status).not.toHaveBeenCalled()
  })

  test('hides previous-round reviewer assignments from reviewers without visibility', async () => {
    const { req, res, next } = makeReviewerContext()

    await previousRound(req, res, next)

    expect(reviewRoundServiceMock.getPreviousRound).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('hides checklist review details from reviewers without visibility', async () => {
    const { req, res, next } = makeReviewerContext()

    await listSubmissionReviews(req, res, next)

    expect(reviewerChecklistServiceMock.listSubmissionReviewsForStaff).not.toHaveBeenCalled()
    expect(coiServiceMock.hasConflict).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('SUBMISSION_NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })
})
