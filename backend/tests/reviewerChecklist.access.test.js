/**
 * Ethic-Net — reviewer checklist visibility regression tests
 */

import { jest } from '@jest/globals'

const prismaMock = {
  submission: {
    findFirst: jest.fn(),
  },
}

const serviceMock = {
  listSubmissionReviewsForStaff: jest.fn(),
}

const rolesMock = {
  getRequestRole: jest.fn(),
}

const coiServiceMock = {
  hasConflict: jest.fn(),
}

const submissionsControllerMock = {
  roleFilter: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/services/reviewerChecklist.service.js', () => serviceMock)
jest.unstable_mockModule('../src/utils/roles.js', () => rolesMock)
jest.unstable_mockModule('../src/services/coi.service.js', () => coiServiceMock)
jest.unstable_mockModule('../src/controllers/submissions.controller.js', () => submissionsControllerMock)

const { listSubmissionReviews } = await import('../src/controllers/reviewerChecklist.controller.js')

/**
 * Builds a reviewer list-reviews request context.
 * @returns {{ req: object, res: object, next: jest.Mock }}
 */
function makeContext() {
  const req = {
    params: { id: 'ETH-2026-001' },
    user: { id: 'rev-1', roles: ['REVIEWER'], activeRole: 'REVIEWER' },
  }
  const res = { json: jest.fn() }
  const next = jest.fn()
  return { req, res, next }
}

describe('reviewer checklist review visibility', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    rolesMock.getRequestRole.mockReturnValue('REVIEWER')
    submissionsControllerMock.roleFilter.mockResolvedValue({ id: 'sub-1', isActive: true })
    coiServiceMock.hasConflict.mockResolvedValue({ conflict: false })
    serviceMock.listSubmissionReviewsForStaff.mockResolvedValue({ fields: [], reviews: [] })
  })

  test('returns not found when reviewer cannot see the submission', async () => {
    prismaMock.submission.findFirst.mockResolvedValue(null)
    const { req, res, next } = makeContext()

    await listSubmissionReviews(req, res, next)

    expect(serviceMock.listSubmissionReviewsForStaff).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0][0].code).toBe('NOT_FOUND')
    expect(res.json).not.toHaveBeenCalled()
  })

  test('lists only submitted reviews for a visible reviewer submission', async () => {
    prismaMock.submission.findFirst.mockResolvedValue({ id: 'sub-1' })
    const { req, res, next } = makeContext()

    await listSubmissionReviews(req, res, next)

    expect(serviceMock.listSubmissionReviewsForStaff).toHaveBeenCalledWith('sub-1', {
      submittedOnly: true,
    })
    expect(res.json).toHaveBeenCalledWith({ data: { fields: [], reviews: [] } })
    expect(next).not.toHaveBeenCalled()
  })
})
