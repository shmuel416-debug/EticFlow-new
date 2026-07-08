/**
 * Ethic-Net — recordDecision committee gate tests
 */

import { jest } from '@jest/globals'

const prismaMock = {
  institutionSetting: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
  },
  submission: {
    findFirst: jest.fn(),
    update: jest.fn(),
  },
  submissionVote: {
    findMany: jest.fn(),
  },
  comment: {
    create: jest.fn(),
  },
  $transaction: jest.fn(),
}

const statusServiceMock = {
  can: jest.fn(),
  getAllowedTransitions: jest.fn(),
  getNonTerminalCodes: jest.fn(),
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
  getPreviousRound: jest.fn(),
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

const { getVotes, recordDecision, recordVote } = await import('../src/controllers/submissions.status.controller.js')

/**
 * Builds default request/response test objects.
 * @returns {{ req: any, res: any, next: any }}
 */
function makeContext(body = {}) {
  const req = {
    params: { id: 'sub-1' },
    body: {
      decision: 'APPROVED',
      requiresCommittee: true,
      ...body,
    },
    user: { id: 'chair-1', roles: ['CHAIRMAN'], activeRole: 'CHAIRMAN' },
  }
  const res = { json: jest.fn() }
  const next = jest.fn()
  return { req, res, next }
}

describe('submissions.status recordDecision committee gates', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    statusServiceMock.can.mockResolvedValue(true)
    statusServiceMock.getAllowedTransitions.mockResolvedValue({ next: ['APPROVED'] })
    statusServiceMock.getNonTerminalCodes.mockResolvedValue(['SUBMITTED', 'IN_REVIEW'])
    prismaMock.institutionSetting.findMany.mockResolvedValue([
      { key: 'decision_model', value: 'IRB_FULL' },
      { key: 'committee_quorum_min_votes', value: '3' },
    ])
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false' })
    prismaMock.submission.findFirst
      .mockResolvedValueOnce({
        id: 'sub-1',
        status: 'IN_REVIEW',
        track: 'FULL',
        applicationId: 'ETH-2026-001',
      })
      .mockResolvedValueOnce({
        id: 'sub-1',
        status: 'APPROVED',
        approvalRoute: 'COMMITTEE',
      })
    prismaMock.submissionVote.findMany.mockResolvedValue([
      { decision: 'APPROVED' },
      { decision: 'APPROVED' },
      { decision: 'REJECTED' },
    ])
    prismaMock.$transaction.mockImplementation(async (ops) => {
      if (typeof ops === 'function') return ops(prismaMock)
      await Promise.all(ops)
    })
    reviewRoundServiceMock.closeCurrentRound.mockResolvedValue(undefined)
    pdfServiceMock.generateApprovalLetter.mockResolvedValue(undefined)
    notificationServiceMock.notifyStatusChange.mockResolvedValue(undefined)
    slaServiceMock.setDueDates.mockResolvedValue(undefined)
  })

  test('records full-track approval as committee when quorum supports it', async () => {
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

  test('blocks full-track approval before committee quorum is met', async () => {
    prismaMock.submissionVote.findMany.mockResolvedValue([{ decision: 'APPROVED' }])
    const { req, res, next } = makeContext({ requiresCommittee: false })
    await recordDecision(req, res, next)

    expect(prismaMock.$transaction).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('QUORUM_NOT_MET')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('blocks full-track approval when votes support another decision', async () => {
    prismaMock.submissionVote.findMany.mockResolvedValue([
      { decision: 'APPROVED' },
      { decision: 'REJECTED' },
      { decision: 'REJECTED' },
    ])
    const { req, res, next } = makeContext({ requiresCommittee: false })
    await recordDecision(req, res, next)

    expect(prismaMock.$transaction).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('VOTE_MAJORITY_MISMATCH')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('allows expedited-track approval without committee votes', async () => {
    prismaMock.submission.findFirst
      .mockReset()
      .mockResolvedValueOnce({
        id: 'sub-1',
        status: 'IN_REVIEW',
        track: 'EXPEDITED',
        applicationId: 'ETH-2026-001',
      })
      .mockResolvedValueOnce({
        id: 'sub-1',
        status: 'APPROVED',
        approvalRoute: 'EXPEDITED',
      })
    const { req, res, next } = makeContext({ requiresCommittee: false })
    await recordDecision(req, res, next)

    expect(prismaMock.submissionVote.findMany).not.toHaveBeenCalled()
    expect(prismaMock.submission.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { status: 'APPROVED', approvalRoute: 'EXPEDITED' },
    })
    expect(next).not.toHaveBeenCalled()
  })
})

describe('submissions.status committee vote visibility', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    statusServiceMock.getNonTerminalCodes.mockResolvedValue(['SUBMITTED', 'IN_REVIEW'])
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false' })
    prismaMock.submission.findFirst.mockResolvedValue(null)
  })

  test('blocks unrelated reviewer from reading votes', async () => {
    const req = {
      params: { id: 'sub-locked' },
      user: { id: 'rev-1', roles: ['REVIEWER'], activeRole: 'REVIEWER' },
    }
    const res = { json: jest.fn() }
    const next = jest.fn()

    await getVotes(req, res, next)

    expect(prismaMock.submission.findFirst).toHaveBeenCalledWith({
      where: {
        isActive: true,
        OR: [{ reviewerId: 'rev-1' }, { secondaryReviewerId: 'rev-1' }],
        id: 'sub-locked',
      },
    })
    expect(prismaMock.submissionVote.findMany).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('blocks unrelated reviewer from writing votes', async () => {
    const req = {
      params: { id: 'sub-locked' },
      body: { decision: 'APPROVED' },
      user: { id: 'rev-1', roles: ['REVIEWER'], activeRole: 'REVIEWER' },
    }
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
    const next = jest.fn()

    await recordVote(req, res, next)

    expect(prismaMock.submissionVote.findMany).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })
})
