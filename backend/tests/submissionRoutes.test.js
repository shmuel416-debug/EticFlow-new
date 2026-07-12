/**
 * Ethic-Net — frontend submission route helper regression tests
 */

import { buildResearcherSubmissionPath } from '../../frontend/src/utils/submissionRoutes.js'

describe('buildResearcherSubmissionPath', () => {
  test('routes pending revisions to status page before editing starts', () => {
    const path = buildResearcherSubmissionPath({
      applicationId: 'ETH-2026-001',
      title: 'Revision Required',
      status: 'PENDING_REVISION',
    })

    expect(path).toBe('/submissions/ETH-2026-001/revision-required')
  })

  test('routes revision drafts directly to the editor', () => {
    const path = buildResearcherSubmissionPath({
      applicationId: 'ETH-2026-001',
      title: 'Revision Required',
      status: 'REVISION_DRAFT',
    })

    expect(path).toBe('/submissions/ETH-2026-001/edit/revision-required')
  })
})
