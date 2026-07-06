/**
 * Ethic-Net — SLA service regression tests.
 */

import { jest } from '@jest/globals'

const prismaMock = {
  institutionSetting: {
    findMany: jest.fn(),
  },
  sLATracking: {
    findMany: jest.fn(),
    update: jest.fn(),
  },
  user: {
    findMany: jest.fn(),
  },
}

const statusServiceMock = {
  getNonTerminalCodes: jest.fn(),
  getSlaPhase: jest.fn(),
}

const notificationServiceMock = {
  notifyUser: jest.fn(),
}

jest.unstable_mockModule('../src/config/database.js', () => ({
  default: prismaMock,
}))
jest.unstable_mockModule('../src/services/status.service.js', () => statusServiceMock)
jest.unstable_mockModule('../src/services/notification.service.js', () => notificationServiceMock)

const { runSlaCheck } = await import('../src/services/sla.service.js')

describe('sla.service runSlaCheck', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(console, 'log').mockImplementation(() => {})
    prismaMock.institutionSetting.findMany.mockResolvedValue([])
    prismaMock.sLATracking.findMany.mockResolvedValue([])
    prismaMock.user.findMany.mockResolvedValue([])
    statusServiceMock.getNonTerminalCodes.mockResolvedValue(['SUBMITTED', 'IN_REVIEW'])
  })

  afterEach(() => {
    console.log.mockRestore()
  })

  test('loads escalation users through the multi-role array field', async () => {
    await runSlaCheck()

    expect(prismaMock.user.findMany).toHaveBeenCalledWith({
      where: {
        isActive: true,
        roles: { hasSome: ['SECRETARY', 'CHAIRMAN', 'ADMIN'] },
      },
      select: { id: true },
    })
  })
})
