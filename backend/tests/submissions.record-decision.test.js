/**
 * Ethic-Net — recordDecision chairman-final approval tests
 */

import { jest } from '@jest/globals'

const prismaMock = {
  submission: {
    findFirst: jest.fn(),
    update: jest.fn(),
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
  submissionVote: {
    findMany: jest.fn(),
    upsert: jest.fn(),
  },
  comment: {
    create: jest.fn(),
  },
  $transaction: jest.fn(),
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
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)
jest.unstable_mockModule('../src/services/notification.service.js', () => notificationServiceMock)
jest.unstable_mockModule('../src/services/sla.service.js', () => slaServiceMock)
jest.unstable_mockModule('../src/services/review-round.service.js', () => reviewRoundServiceMock)
jest.unstable_mockModule('../src/services/pdf.service.js', () => pdfServiceMock)

const { recordDecision, recordVote } = await import('../src/controllers/submissions.status.controller.js')

/**
 * Builds default request/response test objects.
 * @returns {{ req: any, res: any, next: any }}
 */
function makeContext(body = {}, user = { id: 'chair-1', roles: ['CHAIRMAN'], activeRole: 'CHAIRMAN' }) {
  const req = {
    params: { id: 'sub-1' },
    body: {
      decision: 'APPROVED',
      requiresCommittee: true,
      ...body,
    },
    user,
  }
  const res = {
    locals: {},
    status: jest.fn(() => res),
    json: jest.fn(),
  }
  const next = jest.fn()
  return { req, res, next }
}

describe('submissions.status recordDecision chairman-final', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    statusServiceMock.can.mockResolvedValue(true)
    statusServiceMock.getAllowedTransitions.mockResolvedValue({ next: ['APPROVED'] })
    prismaMock.institutionSetting.findMany.mockResolvedValue([
      { key: 'decision_model', value: 'IRB_FULL' },
      { key: 'committee_quorum_min_votes', value: '3' },
    ])
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false', isActive: true })
    prismaMock.meetingAgendaItem.findFirst.mockResolvedValue(null)
    prismaMock.meetingAttendee.findFirst.mockResolvedValue(null)
    prismaMock.submissionVote.findMany.mockResolvedValue([])
    prismaMock.submissionVote.upsert.mockResolvedValue({ id: 'vote-1', submissionId: 'sub-1' })
    prismaMock.submission.findFirst
      .mockResolvedValueOnce({
        id: 'sub-1',
        status: 'IN_REVIEW',
        track: 'FULL',
        applicationId: 'ETH-2026-001',
        reviewerId: 'rev-assigned',
        secondaryReviewerId: null,
      })
      .mockResolvedValueOnce({
        id: 'sub-1',
        status: 'APPROVED',
        approvalRoute: 'COMMITTEE',
      })
    prismaMock.$transaction.mockImplementation(async (ops) => {
      if (typeof ops === 'function') return ops(prismaMock)
      await Promise.all(ops)
    })
    reviewRoundServiceMock.closeCurrentRound.mockResolvedValue(undefined)
    pdfServiceMock.generateApprovalLetter.mockResolvedValue(undefined)
    notificationServiceMock.notifyStatusChange.mockResolvedValue(undefined)
    slaServiceMock.setDueDates.mockResolvedValue(undefined)
  })

  test('rejects full approval when committee quorum is missing', async () => {
    const { req, res, next } = makeContext({ requiresCommittee: false })
    await recordDecision(req, res, next)

    expect(prismaMock.submission.update).not.toHaveBeenCalled()
    expect(prismaMock.$transaction).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('QUORUM_NOT_MET')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('approves full review with committee route when votes meet quorum and majority', async () => {
    prismaMock.submissionVote.findMany.mockResolvedValue([
      { decision: 'APPROVED' },
      { decision: 'APPROVED' },
      { decision: 'APPROVED' },
    ])

    const { req, res, next } = makeContext({ requiresCommittee: false })
    await recordDecision(req, res, next)

    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1)
    expect(prismaMock.submission.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { status: 'APPROVED', approvalRoute: 'COMMITTEE' },
    })
    expect(next).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith({
      submission: expect.objectContaining({ status: 'APPROVED', approvalRoute: 'COMMITTEE' }),
    })
  })

  test('rejects unrelated reviewer vote when meeting voting is not enforced', async () => {
    prismaMock.submission.findFirst.mockReset()
    prismaMock.submission.findFirst.mockResolvedValueOnce({
      id: 'sub-1',
      status: 'IN_REVIEW',
      reviewerId: 'rev-assigned',
      secondaryReviewerId: null,
    })
    const { req, res, next } = makeContext(
      { decision: 'APPROVED', note: '' },
      { id: 'rev-other', roles: ['REVIEWER'], activeRole: 'REVIEWER' }
    )

    await recordVote(req, res, next)

    expect(prismaMock.submissionVote.upsert).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].statusCode).toBe(403)
    expect(res.json).not.toHaveBeenCalled()
  })

  test('allows assigned reviewer vote when meeting voting is not enforced', async () => {
    prismaMock.submission.findFirst.mockReset()
    prismaMock.submission.findFirst.mockResolvedValueOnce({
      id: 'sub-1',
      status: 'IN_REVIEW',
      reviewerId: 'rev-assigned',
      secondaryReviewerId: null,
    })
    const { req, res, next } = makeContext(
      { decision: 'APPROVED', note: '' },
      { id: 'rev-assigned', roles: ['REVIEWER'], activeRole: 'REVIEWER' }
    )

    await recordVote(req, res, next)

    expect(prismaMock.submissionVote.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ voterId: 'rev-assigned', meetingId: null }),
      update: expect.objectContaining({ meetingId: null }),
    }))
    expect(res.status).toHaveBeenCalledWith(201)
    expect(next).not.toHaveBeenCalled()
  })
})
