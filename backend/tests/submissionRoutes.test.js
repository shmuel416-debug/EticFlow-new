/**
 * Ethic-Net — frontend submission route helper regression tests.
 */

import { buildResearcherSubmissionPath } from '../../frontend/src/utils/submissionRoutes.js'

describe('buildResearcherSubmissionPath', () => {
  test('routes pending revisions to status page so revision editing can be started', () => {
    const path = buildResearcherSubmissionPath({
      applicationId: 'ETH-2026-001',
      title: 'Revision needed',
      status: 'PENDING_REVISION',
    })

    expect(path).toBe('/submissions/ETH-2026-001/revision-needed')
    expect(path).not.toContain('/edit')
  })
})
