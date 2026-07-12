/**
 * Ethic-Net — submission vote access regression tests
 */

import { jest } from '@jest/globals'

const prismaMock = {
  submission: {
    findFirst: jest.fn(),
  },
  institutionSetting: {
    findUnique: jest.fn(),
  },
  meetingAgendaItem: {
    findFirst: jest.fn(),
  },
  meetingAttendee: {
    findFirst: jest.fn(),
  },
  submissionVote: {
    upsert: jest.fn(),
  },
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))

const { recordVote } = await import('../src/controllers/submissions.status.controller.js')

/**
 * Builds a reviewer vote request context.
 * @returns {{ req: object, res: object, next: jest.Mock }}
 */
function makeContext() {
  const req = {
    params: { id: 'sub-1' },
    body: { decision: 'APPROVED' },
    user: { id: 'rev-1', roles: ['REVIEWER'], activeRole: 'REVIEWER' },
  }
  const res = {
    locals: {},
    status: jest.fn(() => res),
    json: jest.fn(),
  }
  const next = jest.fn()
  return { req, res, next }
}

describe('submissions.status recordVote access', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    prismaMock.institutionSetting.findUnique.mockResolvedValue({ value: 'false', isActive: true })
    prismaMock.meetingAgendaItem.findFirst.mockResolvedValue(null)
    prismaMock.meetingAttendee.findFirst.mockResolvedValue(null)
    prismaMock.submissionVote.upsert.mockResolvedValue({ id: 'vote-1', decision: 'APPROVED' })
  })

  test('blocks unassigned reviewers from voting arbitrary submissions', async () => {
    prismaMock.submission.findFirst.mockResolvedValue({
      id: 'sub-1',
      status: 'IN_REVIEW',
      reviewerId: 'rev-2',
      secondaryReviewerId: null,
    })
    const { req, res, next } = makeContext()

    await recordVote(req, res, next)

    expect(prismaMock.submissionVote.upsert).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('FORBIDDEN')
    expect(res.status).not.toHaveBeenCalled()
  })

  test('allows an assigned reviewer to vote', async () => {
    prismaMock.submission.findFirst.mockResolvedValue({
      id: 'sub-1',
      status: 'IN_REVIEW',
      reviewerId: 'rev-1',
      secondaryReviewerId: null,
    })
    const { req, res, next } = makeContext()

    await recordVote(req, res, next)

    expect(prismaMock.submissionVote.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ submissionId: 'sub-1', voterId: 'rev-1' }),
    }))
    expect(res.status).toHaveBeenCalledWith(201)
    expect(next).not.toHaveBeenCalled()
  })
})
