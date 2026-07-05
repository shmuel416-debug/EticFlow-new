/**
 * Ethic-Net — Submission Visibility Service
 * Builds shared Prisma filters for role-based submission access.
 */

import prisma from '../config/database.js'
import { buildReviewerConflictExclusion } from './coi.service.js'
import { getNonTerminalCodes } from './status.service.js'

const REVIEWER_PEER_VISIBILITY_KEY = 'reviewer_peer_visibility'

/**
 * Returns true when reviewer peer visibility is enabled.
 * @returns {Promise<boolean>}
 */
async function isPeerVisibilityEnabled() {
  const setting = await prisma.institutionSetting.findUnique({
    where: { key: REVIEWER_PEER_VISIBILITY_KEY },
    select: { value: true },
  })
  return setting?.value === 'true'
}

/**
 * Builds peer visibility clause while excluding conflicted submissions.
 * Visible range: active (non-terminal except DRAFT) plus approved submissions.
 * @param {{ id: string }} user
 * @param {{ submissionIds: string[], userIds: string[], departments: string[] }} exclusion
 * @returns {Promise<object>}
 */
async function buildReviewerPeerClause(user, exclusion) {
  const nonTerminal = await getNonTerminalCodes()
  const visibleStatuses = [
    ...nonTerminal.filter((code) => code !== 'DRAFT'),
    'APPROVED',
  ]
  const peerClause = {
    status: { in: visibleStatuses },
    authorId: { notIn: exclusion.userIds?.length ? exclusion.userIds : [user.id] },
  }
  if (exclusion.submissionIds?.length) {
    peerClause.id = { notIn: exclusion.submissionIds }
  }
  if (exclusion.departments?.length) {
    peerClause.NOT = exclusion.departments.map((department) => ({
      author: { is: { department: { equals: department, mode: 'insensitive' } } },
    }))
  }
  return peerClause
}

/**
 * Builds reviewer actionable-assignment clause (pending checklist review).
 * @param {string} userId
 * @returns {object}
 */
function buildActionableAssignmentClause(userId) {
  const pendingReview = {
    NOT: {
      checklistReviews: {
        some: { reviewerId: userId, status: 'SUBMITTED' },
      },
    },
  }
  return {
    OR: [
      {
        reviewerId: userId,
        status: { in: ['ASSIGNED', 'ASSIGNED_SECONDARY'] },
        ...pendingReview,
      },
      {
        secondaryReviewerId: userId,
        status: { in: ['ASSIGNED', 'ASSIGNED_SECONDARY'] },
        ...pendingReview,
      },
    ],
  }
}

/**
 * Builds a Prisma `where` clause based on the requester's role.
 * @param {{ id: string, roles: string[] }} user
 * @param {string} activeRole
 * @param {object} [extra={}] - Additional where conditions to merge
 * @returns {Promise<object>} Prisma where clause
 */
export async function roleFilter(user, activeRole, extra = {}) {
  const { assignedToMe, actionableOnly, excludeMyAssignments, ...restExtra } = extra
  const base = { isActive: true }
  if (activeRole === 'RESEARCHER') base.authorId = user.id
  if (activeRole === 'REVIEWER' || (activeRole === 'CHAIRMAN' && assignedToMe)) {
    if (actionableOnly && assignedToMe) {
      const actionable = buildActionableAssignmentClause(assignedToMe)
      if (restExtra.OR) {
        const { OR, ...rest } = restExtra
        return { AND: [{ ...base, ...rest, ...actionable }, { OR }] }
      }
      return { ...base, ...restExtra, ...actionable }
    }
    if (assignedToMe) {
      base.OR = [{ reviewerId: assignedToMe }, { secondaryReviewerId: assignedToMe }]
    } else if (activeRole === 'REVIEWER') {
      if (!(await isPeerVisibilityEnabled())) {
        if (excludeMyAssignments) {
          return { ...base, ...restExtra, id: { in: [] } }
        }
        base.OR = [{ reviewerId: user.id }, { secondaryReviewerId: user.id }]
      } else {
        const exclusion = await buildReviewerConflictExclusion(user.id)
        if (exclusion.blockAll) {
          if (excludeMyAssignments) {
            return { ...base, ...restExtra, id: { in: [] } }
          }
          base.OR = [{ reviewerId: user.id }, { secondaryReviewerId: user.id }]
        } else if (excludeMyAssignments) {
          base.OR = [await buildReviewerPeerClause(user, exclusion)]
        } else {
          base.OR = [
            { reviewerId: user.id },
            { secondaryReviewerId: user.id },
            await buildReviewerPeerClause(user, exclusion),
          ]
        }
      }
    }
  }
  if (restExtra.OR) {
    const { OR, ...rest } = restExtra
    return { AND: [{ ...base, ...rest }, { OR }] }
  }
  return { ...base, ...restExtra }
}
