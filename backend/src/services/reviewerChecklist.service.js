/**
 * reviewerChecklist.service.js
 * Business logic for the dynamic reviewer checklist system.
 * Handles template management (admin) and review lifecycle (reviewer).
 */

import prisma from '../config/database.js';
import { AppError } from '../utils/errors.js';
import { notifyStatusChange } from './notification.service.js';
import { setDueDates } from './sla.service.js';
import { flattenSchemaFields } from '../utils/formSchema.js';
import { ensureCurrentRound } from './review-round.service.js';

// ─── Template queries ────────────────────────────────────────────────────────

/**
 * Find the active+published template for a given track.
 * Prefers a track-specific template; falls back to the null-track (universal) template.
 * @param {string|null} track - Submission track or null
 * @returns {Promise<object|null>}
 */
export async function getActiveTemplate(track) {
  const specific = track
    ? await prisma.reviewerChecklistTemplate.findFirst({
        where: { isActive: true, isPublished: true, track },
      })
    : null;
  if (specific) return specific;

  return prisma.reviewerChecklistTemplate.findFirst({
    where: { isActive: true, isPublished: true, track: null },
  });
}

/**
 * Return a full template with ordered sections and active items.
 * @param {string} templateId
 * @returns {Promise<object>}
 */
export async function getTemplateWithSections(templateId) {
  const template = await prisma.reviewerChecklistTemplate.findUnique({
    where: { id: templateId },
    include: {
      sections: {
        orderBy: { orderIndex: 'asc' },
        include: {
          items: {
            where: { isActive: true },
            orderBy: { orderIndex: 'asc' },
          },
        },
      },
    },
  });
  if (!template) throw new AppError('Template not found', 'TEMPLATE_NOT_FOUND', 404);
  return template;
}

/**
 * List all templates, newest first.
 * @returns {Promise<object[]>}
 */
export async function listTemplates() {
  return prisma.reviewerChecklistTemplate.findMany({
    orderBy: { createdAt: 'desc' },
    include: { _count: { select: { sections: true, reviews: true } } },
  });
}

// ─── Template mutations ──────────────────────────────────────────────────────

/**
 * Create a new DRAFT template (not active, not published).
 * @param {{ name: string, nameEn: string, track?: string|null }} data
 * @returns {Promise<object>}
 */
export async function createTemplate(data) {
  return prisma.reviewerChecklistTemplate.create({
    data: { ...data, isActive: false, isPublished: false, version: 1 },
  });
}

/**
 * Update template metadata. Blocked if already published.
 * @param {string} templateId
 * @param {{ name?: string, nameEn?: string, track?: string|null, sections?: object[] }} data
 * @returns {Promise<object>}
 */
export async function updateTemplate(templateId, data) {
  const tpl = await prisma.reviewerChecklistTemplate.findUnique({ where: { id: templateId } })
  if (!tpl) throw new AppError('Template not found', 'TEMPLATE_NOT_FOUND', 404)
  if (tpl.isPublished) throw new AppError('Cannot edit a published template', 'TEMPLATE_PUBLISHED', 409)

  const { sections, ...metadata } = data
  if (!Array.isArray(sections)) {
    return prisma.reviewerChecklistTemplate.update({ where: { id: templateId }, data: metadata })
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.reviewerChecklistTemplate.update({
      where: { id: templateId },
      data: metadata,
    })

    await tx.reviewerChecklistSection.deleteMany({ where: { templateId } })
    for (const section of sections) {
      const createdSection = await tx.reviewerChecklistSection.create({
        data: {
          templateId,
          code: section.code,
          title: section.title,
          titleEn: section.titleEn,
          description: section.description ?? null,
          answerType: section.answerType,
          yesIsProblem: Boolean(section.yesIsProblem),
          orderIndex: section.orderIndex,
        },
      })

      for (const item of section.items || []) {
        await tx.reviewerChecklistItem.create({
          data: {
            sectionId: createdSection.id,
            code: item.code,
            label: item.label,
            labelEn: item.labelEn,
            helpText: item.helpText ?? null,
            helpTextEn: item.helpTextEn ?? null,
            orderIndex: item.orderIndex,
            isRequired: item.isRequired !== false,
            requiresDetails: Boolean(item.requiresDetails),
            conditional: item.conditional ?? null,
          },
        })
      }
    }
    return updated
  })
}

/**
 * Publish a template: activate it and deactivate the previous active for the same track.
 * @param {string} templateId
 * @param {string} adminId - ID of admin performing the action
 * @returns {Promise<object>}
 */
export async function publishTemplate(templateId, adminId) {
  const tpl = await prisma.reviewerChecklistTemplate.findUnique({ where: { id: templateId } });
  if (!tpl) throw new AppError('Template not found', 'TEMPLATE_NOT_FOUND', 404);
  if (tpl.isPublished) throw new AppError('Template already published', 'ALREADY_PUBLISHED', 409);

  return prisma.$transaction(async (tx) => {
    await tx.reviewerChecklistTemplate.updateMany({
      where: { isActive: true, track: tpl.track, id: { not: templateId } },
      data: { isActive: false },
    });

    const published = await tx.reviewerChecklistTemplate.update({
      where: { id: templateId },
      data: { isActive: true, isPublished: true, publishedAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        userId: adminId,
        action: 'REVIEWER_CHECKLIST_TEMPLATE_PUBLISHED',
        entityType: 'ReviewerChecklistTemplate',
        entityId: templateId,
        metaJson: { name: tpl.name, track: tpl.track, version: tpl.version },
      },
    });

    return published;
  });
}

/**
 * Deep-clone a template with all its sections and items.
 * The clone is a DRAFT with version incremented.
 * @param {string} templateId
 * @param {string} adminId
 * @returns {Promise<object>}
 */
export async function cloneTemplate(templateId, adminId) {
  const source = await getTemplateWithSections(templateId);

  return prisma.$transaction(async (tx) => {
    const maxVersion = await tx.reviewerChecklistTemplate.aggregate({
      where: { name: source.name },
      _max: { version: true },
    });

    const clone = await tx.reviewerChecklistTemplate.create({
      data: {
        name: source.name,
        nameEn: source.nameEn,
        track: source.track,
        version: (maxVersion._max.version ?? source.version) + 1,
        isActive: false,
        isPublished: false,
      },
    });

    for (const section of source.sections) {
      const { items, id: _sid, templateId: _tid, createdAt: _sc, updatedAt: _su, ...sectionData } = section;
      const newSection = await tx.reviewerChecklistSection.create({
        data: { ...sectionData, templateId: clone.id },
      });

      for (const item of items) {
        const { id: _iid, sectionId: _isid, createdAt: _ic, updatedAt: _iu, ...itemData } = item;
        await tx.reviewerChecklistItem.create({ data: { ...itemData, sectionId: newSection.id } });
      }
    }

    await tx.auditLog.create({
      data: {
        userId: adminId,
        action: 'REVIEWER_CHECKLIST_TEMPLATE_CLONED',
        entityType: 'ReviewerChecklistTemplate',
        entityId: clone.id,
        metaJson: { sourceId: templateId, version: clone.version },
      },
    });

    return clone;
  });
}

// ─── Section mutations ───────────────────────────────────────────────────────

/**
 * @param {string} templateId
 * @param {object} data - section fields
 */
async function assertTemplateEditable(templateId) {
  const tpl = await prisma.reviewerChecklistTemplate.findUnique({ where: { id: templateId } });
  if (!tpl) throw new AppError('Template not found', 'TEMPLATE_NOT_FOUND', 404);
  if (tpl.isPublished) throw new AppError('Cannot edit a published template', 'TEMPLATE_PUBLISHED', 409);
  return tpl;
}

/**
 * Add a section to a draft template.
 * @param {string} templateId
 * @param {object} data
 */
export async function createSection(templateId, data) {
  await assertTemplateEditable(templateId);
  return prisma.reviewerChecklistSection.create({ data: { ...data, templateId } });
}

/**
 * Update section fields. Template must be a draft.
 * @param {string} sectionId
 * @param {object} data
 */
export async function updateSection(sectionId, data) {
  const section = await prisma.reviewerChecklistSection.findUnique({ where: { id: sectionId } });
  if (!section) throw new AppError('Section not found', 'SECTION_NOT_FOUND', 404);
  await assertTemplateEditable(section.templateId);
  return prisma.reviewerChecklistSection.update({ where: { id: sectionId }, data });
}

/**
 * Hard-delete a section only if the parent template has no submitted reviews.
 * @param {string} sectionId
 */
export async function deleteSection(sectionId) {
  const section = await prisma.reviewerChecklistSection.findUnique({ where: { id: sectionId } });
  if (!section) throw new AppError('Section not found', 'SECTION_NOT_FOUND', 404);

  const reviewCount = await prisma.reviewerChecklistReview.count({
    where: { templateId: section.templateId },
  });
  if (reviewCount > 0) {
    throw new AppError(
      'Cannot delete section: template has existing reviews',
      'SECTION_HAS_REVIEWS',
      409
    );
  }

  return prisma.reviewerChecklistSection.delete({ where: { id: sectionId } });
}

// ─── Item mutations ──────────────────────────────────────────────────────────

/**
 * Add an item to a section.
 * @param {string} sectionId
 * @param {object} data
 */
export async function createItem(sectionId, data) {
  const section = await prisma.reviewerChecklistSection.findUnique({ where: { id: sectionId } });
  if (!section) throw new AppError('Section not found', 'SECTION_NOT_FOUND', 404);
  return prisma.reviewerChecklistItem.create({ data: { ...data, sectionId } });
}

/**
 * Update item fields.
 * @param {string} itemId
 * @param {object} data
 */
export async function updateItem(itemId, data) {
  const item = await prisma.reviewerChecklistItem.findUnique({ where: { id: itemId } });
  if (!item) throw new AppError('Item not found', 'ITEM_NOT_FOUND', 404);
  return prisma.reviewerChecklistItem.update({ where: { id: itemId }, data });
}

/**
 * Soft-delete an item (isActive = false). Never hard-deletes.
 * @param {string} itemId
 */
export async function deactivateItem(itemId) {
  const item = await prisma.reviewerChecklistItem.findUnique({ where: { id: itemId } });
  if (!item) throw new AppError('Item not found', 'ITEM_NOT_FOUND', 404);
  return prisma.reviewerChecklistItem.update({ where: { id: itemId }, data: { isActive: false } });
}

/**
 * Bulk-reorder items by setting orderIndex.
 * @param {Array<{ id: string, orderIndex: number }>} items
 */
export async function reorderItems(items) {
  return prisma.$transaction(
    items.map(({ id, orderIndex }) =>
      prisma.reviewerChecklistItem.update({ where: { id }, data: { orderIndex } })
    )
  );
}

// ─── Review lifecycle ────────────────────────────────────────────────────────

/**
 * Returns one submission with reviewer access checks and dynamic schema fields.
 * @param {string} submissionId
 * @param {string} reviewerId
 * @returns {Promise<{ submission: object, fields: object[], dataJson: object }>}
 */
async function getReviewSubmissionContext(submissionId, reviewerId) {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      formConfig: { select: { schemaJson: true } },
      versions: { orderBy: { versionNum: 'desc' }, take: 1, select: { dataJson: true } },
    },
  });
  if (!submission) throw new AppError('Submission not found', 'SUBMISSION_NOT_FOUND', 404);
  if (submission.reviewerId !== reviewerId && submission.secondaryReviewerId !== reviewerId) {
    throw new AppError('Forbidden', 'FORBIDDEN', 403);
  }
  const fields = flattenSchemaFields(submission.formConfig?.schemaJson);
  return { submission, fields, dataJson: submission.versions?.[0]?.dataJson ?? {} };
}

/**
 * Validates that each response refers to an existing form field key.
 * @param {object[]} responses
 * @param {Set<string>} allowedKeys
 * @returns {void}
 */
function validateResponseFieldKeys(responses, allowedKeys) {
  const unknown = responses
    .map((row) => row.fieldKey)
    .filter((fieldKey) => !allowedKeys.has(fieldKey));
  if (unknown.length > 0) {
    throw new AppError(
      `${unknown.length} response(s) reference unknown form fields`,
      'UNKNOWN_FIELD_KEY',
      422,
      { fieldKeys: unknown }
    );
  }
}

/**
 * Builds a map keyed by fieldKey from response rows.
 * @param {Array<{ fieldKey: string, status: string, comment?: string|null }>} rows
 * @returns {Record<string, { status: string, comment?: string|null }>}
 */
function createFieldResponseMap(rows) {
  return rows.reduce((acc, row) => {
    acc[row.fieldKey] = { status: row.status, comment: row.comment ?? null };
    return acc;
  }, {});
}

/**
 * Return existing DRAFT review for this reviewer+submission, or create one.
 * Uses dynamic form fields and no template dependency.
 * @param {string} submissionId
 * @param {string} reviewerId
 * @returns {Promise<{ review: object, fields: object[], dataJson: object, responses: object[] }>}
 */
export async function getOrCreateReview(submissionId, reviewerId) {
  const { fields, dataJson } = await getReviewSubmissionContext(submissionId, reviewerId);
  const round = await ensureCurrentRound(submissionId);
  let review = await prisma.reviewerChecklistReview.findUnique({
    where: { reviewRoundId_reviewerId: { reviewRoundId: round.id, reviewerId } },
  });
  if (!review) {
    review = await prisma.reviewerChecklistReview.create({
      data: { submissionId, reviewerId, reviewRoundId: round.id, templateId: null, status: 'DRAFT' },
    });
  }
  const responses = await prisma.reviewerFieldResponse.findMany({ where: { reviewId: review.id } });
  return { review, fields, dataJson, responses, round };
}

/**
 * Upserts draft field-level responses for a review.
 * @param {string} reviewId
 * @param {string} reviewerId
 * @param {{ responses?: object[], generalNote?: string, impression?: string }} payload
 * @returns {Promise<object>}
 */
export async function saveDraft(reviewId, reviewerId, payload) {
  const review = await prisma.reviewerChecklistReview.findUnique({ where: { id: reviewId } });
  if (!review) throw new AppError('Review not found', 'REVIEW_NOT_FOUND', 404);
  if (review.reviewerId !== reviewerId) throw new AppError('Forbidden', 'FORBIDDEN', 403);
  if (review.status === 'SUBMITTED') throw new AppError('Review already submitted', 'ALREADY_SUBMITTED', 409);
  const { fields } = await getReviewSubmissionContext(review.submissionId, reviewerId);
  const responses = Array.isArray(payload.responses) ? payload.responses : [];
  const allowedKeys = new Set(fields.map((field) => field.id || field.key).filter(Boolean));
  validateResponseFieldKeys(responses, allowedKeys);
  return prisma.$transaction(async (tx) => {
    for (const row of responses) {
      await tx.reviewerFieldResponse.upsert({
        where: { reviewId_fieldKey: { reviewId, fieldKey: row.fieldKey } },
        create: {
          reviewId,
          fieldKey: row.fieldKey,
          status: row.status,
          comment: row.comment?.trim() || null,
        },
        update: { status: row.status, comment: row.comment?.trim() || null },
      });
    }
    return tx.reviewerChecklistReview.update({
      where: { id: reviewId },
      data: {
        generalNote: payload.generalNote ?? undefined,
        impression: payload.impression ?? undefined,
      },
    });
  });
}

/**
 * Advances a submission only after all assigned checklist reviews are committed.
 * @param {object} review
 * @param {{ reviewerId?: string|null, secondaryReviewerId?: string|null }} submission
 * @returns {Promise<boolean>}
 */
async function advanceSubmissionIfReviewsComplete(review, submission) {
  const assignedReviewerIds = [submission.reviewerId, submission.secondaryReviewerId].filter(Boolean);
  const roundScope = review.reviewRoundId
    ? { reviewRoundId: review.reviewRoundId }
    : { submissionId: review.submissionId };
  const submittedCount = await prisma.reviewerChecklistReview.count({
    where: {
      ...roundScope,
      reviewerId: { in: assignedReviewerIds },
      status: 'SUBMITTED',
    },
  });
  if (assignedReviewerIds.length > 0 && submittedCount < assignedReviewerIds.length) {
    return false;
  }
  const updated = await prisma.submission.updateMany({
    where: {
      id: review.submissionId,
      isActive: true,
      status: { in: ['ASSIGNED', 'ASSIGNED_SECONDARY'] },
    },
    data: { status: 'IN_REVIEW' },
  });
  return updated.count > 0;
}

/**
 * Submit a completed review. Validates all dynamic form fields are reviewed.
 * @param {string} reviewId
 * @param {string} reviewerId
 * @param {{ recommendation: string, generalNote?: string, impression?: string }} payload
 * @returns {Promise<object>}
 */
export async function submitReview(reviewId, reviewerId, payload) {
  const review = await prisma.reviewerChecklistReview.findUnique({ where: { id: reviewId } });
  if (!review) throw new AppError('Review not found', 'REVIEW_NOT_FOUND', 404);
  if (review.reviewerId !== reviewerId) throw new AppError('Forbidden', 'FORBIDDEN', 403);
  if (review.status === 'SUBMITTED') throw new AppError('Review already submitted', 'ALREADY_SUBMITTED', 409);
  const submission = await prisma.submission.findUnique({
    where: { id: review.submissionId },
    select: {
      id: true,
      status: true,
      reviewerId: true,
      secondaryReviewerId: true,
      formConfig: { select: { schemaJson: true } },
    },
  });
  if (!submission) throw new AppError('Submission not found', 'SUBMISSION_NOT_FOUND', 404);
  if (!['ASSIGNED', 'ASSIGNED_SECONDARY'].includes(submission.status)) {
    throw new AppError('Submission must be in a reviewer-assigned state', 'INVALID_TRANSITION', 409);
  }
  const fields = flattenSchemaFields(submission.formConfig?.schemaJson);
  const allowedKeys = new Set(fields.map((field) => field.id || field.key).filter(Boolean));
  const incomingResponses = Array.isArray(payload.responses) ? payload.responses : [];
  validateResponseFieldKeys(incomingResponses, allowedKeys);
  const existingResponses = await prisma.reviewerFieldResponse.findMany({ where: { reviewId } });
  const mergedByKey = createFieldResponseMap(existingResponses);
  for (const row of incomingResponses) {
    mergedByKey[row.fieldKey] = { status: row.status, comment: row.comment ?? null };
  }
  validateFieldReviewCompletenessFromMap(fields, mergedByKey);
  const submitted = await prisma.$transaction(async (tx) => {
    for (const row of incomingResponses) {
      await tx.reviewerFieldResponse.upsert({
        where: { reviewId_fieldKey: { reviewId, fieldKey: row.fieldKey } },
        create: {
          reviewId,
          fieldKey: row.fieldKey,
          status: row.status,
          comment: row.comment?.trim() || null,
        },
        update: { status: row.status, comment: row.comment?.trim() || null },
      });
    }
    const result = await tx.reviewerChecklistReview.update({
      where: { id: reviewId },
      data: {
        status: 'SUBMITTED',
        recommendation: payload.recommendation,
        generalNote: payload.generalNote ?? null,
        impression: payload.impression ?? null,
        submittedAt: new Date(),
      },
    });
    await tx.auditLog.create({
      data: {
        userId: reviewerId,
        action: 'REVIEWER_CHECKLIST_SUBMITTED',
        entityType: 'ReviewerChecklistReview',
        entityId: reviewId,
        metaJson: { submissionId: review.submissionId, recommendation: payload.recommendation },
      },
    });
    return result;
  });
  const advancedToReview = await advanceSubmissionIfReviewsComplete(review, submission);
  if (advancedToReview) {
    const updatedSubmission = await prisma.submission.findFirst({
      where: { id: review.submissionId, isActive: true },
      include: {
        author: { select: { id: true, email: true } },
        reviewer: { select: { id: true, email: true } },
      },
    });
    if (updatedSubmission) {
      setDueDates(review.submissionId, 'IN_REVIEW').catch(() => {});
      notifyStatusChange(updatedSubmission, 'IN_REVIEW').catch(() => {});
    }
  }
  return submitted;
}

/**
 * Lists reviewer field reviews for a submission (read-only view).
 * @param {string} submissionId
 * @param {{ submittedOnly?: boolean }} [options] - when submittedOnly, returns
 *   only SUBMITTED reviews (used when committee peers view each other's reviews).
 * @returns {Promise<{ fields: object[], reviews: object[] }>}
 */
export async function listSubmissionReviewsForStaff(submissionId, options = {}) {
  const submission = await prisma.submission.findFirst({
    where: { id: submissionId, isActive: true },
    include: {
      formConfig: { select: { schemaJson: true } },
    },
  });
  if (!submission) throw new AppError('Submission not found', 'SUBMISSION_NOT_FOUND', 404);

  const fields = flattenSchemaFields(submission.formConfig?.schemaJson);
  const reviews = await prisma.reviewerChecklistReview.findMany({
    where: {
      submissionId,
      ...(options.submittedOnly ? { status: 'SUBMITTED' } : {}),
    },
    include: {
      reviewer: { select: { id: true, fullName: true, email: true } },
      reviewRound: { select: { roundNum: true } },
      fieldResponses: { orderBy: { fieldKey: 'asc' } },
    },
    orderBy: { createdAt: 'asc' },
  });

  return { fields, reviews };
}

// ─── Internal validation helpers ─────────────────────────────────────────────

/**
 * Validates all form fields have review status and INVALID fields have comments.
 * @param {object[]} fields
 * @param {Record<string, { status: string, comment?: string|null }>} responsesByKey
 * @returns {void}
 */
function validateFieldReviewCompletenessFromMap(fields, responsesByKey) {
  const expectedKeys = fields.map((field) => field.id || field.key).filter(Boolean);
  const missing = expectedKeys.filter((key) => !responsesByKey[key]);
  if (missing.length > 0) {
    throw new AppError(
      `${missing.length} field review(s) are missing`,
      'INCOMPLETE_FIELD_REVIEW',
      422,
      { missingFieldKeys: missing }
    );
  }
  const invalidWithoutComment = expectedKeys.filter((key) => {
    const row = responsesByKey[key];
    return row?.status === 'INVALID' && (!row.comment || row.comment.trim().length < 3);
  });
  if (invalidWithoutComment.length > 0) {
    throw new AppError(
      'Comment is required for INVALID field reviews',
      'INVALID_COMMENT_REQUIRED',
      422,
      { fieldKeys: invalidWithoutComment }
    );
  }
}
