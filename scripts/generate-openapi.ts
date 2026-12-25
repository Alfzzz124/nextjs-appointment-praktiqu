#!/usr/bin/env tsx
/**
 * Generate the OpenAPI spec for `/api/v1` from the Zod schemas that already validate
 * those routes at runtime.
 *
 * Why this exists: `docs/api/openapi.yaml` claims in its header to be "generated from
 * route files", but no generator existed — it was produced once and hand-maintained,
 * so it drifted. It still described client ids as cuid strings after they became
 * numeric `wp_users.ID`. A spec nobody can regenerate is a spec that lies.
 *
 * Migration strategy: this owns one route group at a time. Registered groups are
 * REPLACED in the spec on every run; groups not yet registered are left untouched, so
 * the hand-maintained remainder shrinks as groups are added rather than needing a
 * 187-route rewrite up front.
 *
 *   npm run openapi          # rewrite the owned groups in docs/api/openapi.yaml
 *   npm run openapi -- --check   # fail if the file is stale (for CI)
 *
 * Uses @asteasolutions/zod-to-openapi v7, which peers on zod 3 (v9 requires zod 4).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  OpenAPIRegistry,
  OpenApiGeneratorV3,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import yaml from 'js-yaml';
import { PATIENT_LANGUAGES } from '../src/lib/patient-language';

extendZodWithOpenApi(z);

import {
  clientDetailResponseSchema,
  clientListResponseSchema,
  clientStatisticsSchema,
  clientStatusSchema,
  createClientSchema,
  listClientsQuerySchema,
  updateClientSchema,
  updateStatusSchema,
} from '../src/services/client/validation';
import {
  createSessionNoteSchema,
  listSessionNotesQuerySchema,
  sessionNoteEntrySchema,
  updateSessionNoteSchema,
} from '../src/services/session-notes/validation';
import { AddItemInput, ListPlansQuery } from '../src/types/intervention-plan';
import {
  createServiceSchema,
  updateServiceSchema,
  listServicesQuerySchema,
  serviceListResponseSchema,
  serviceSummarySchema,
  createdServiceSchema,
  serviceCategoryListSchema,
  deleteServiceResponseSchema,
} from '../src/services/service-catalog/validation';
import {
  createPackageSchema,
  updatePackageSchema,
  listPackagesQuerySchema,
  packageViewSchema,
  packageListResponseSchema,
  deletePackageResponseSchema,
} from '../src/services/packages/validation';
import {
  createPurchaseSchema,
  linkScheduledResponseSchema,
  linkSessionSchema,
  linkSlotsResponseSchema,
  packagePaymentBodySchema,
  packagePaymentResponseSchema,
  packagePaymentStatusResponseSchema,
  packageSlotsResponseSchema,
  publicPackageListResponseSchema,
  purchaseCreatedResponseSchema,
  purchaseResponseSchema,
  reconcileResponseSchema,
} from '../src/services/packages/public-validation';
import {
  IDEMPOTENCY_KEY_MAX,
  PURCHASE_STATUSES,
  cancelPurchaseBodySchema,
  packageQuotaResponseSchema,
  refundDoneBodyDocSchema,
  resendLinkResponseSchema,
  staffCancelResponseSchema,
  staffPurchaseListResponseSchema,
  staffPurchaseResponseSchema,
  staffScheduledResponseSchema,
  staffSessionBodySchema,
} from '../src/services/packages/staff-validation';
import {
  endpointHashSchema,
  publicKeyResponseSchema,
  subscribeBodySchema,
  subscribeResponseSchema,
} from '../src/services/push/validation';

const SPEC_PATH = resolve(process.cwd(), 'docs/api/openapi.yaml');
const CHECK_ONLY = process.argv.includes('--check');

/** Route-path prefixes this generator owns. Everything else is left alone. */
const OWNED_PREFIXES = [
  '/api/v1/clients',
  // Added in E5: E3 and E4 changed both payloads, so the hand-written entries for these
  // were describing an API that no longer exists.
  '/api/v1/session-notes',
  '/api/v1/intervention-plans',
  // Added with the service CRUD — these paths were never hand-written, so the generator
  // owns them from birth.
  '/api/v1/services',
  '/api/v1/service-categories',
  '/api/v1/service-packages',
  // Paket sesi fase 2 — milik generator sejak lahir.
  '/api/v1/public/professionals/{id}/packages',
  '/api/v1/public/packages',
  '/api/v1/public/package-purchases',
  '/api/v1/internal/package-sessions',
  // Paket sesi fase 3 — API staf, milik generator sejak lahir (/api/v1/clients sudah dimiliki).
  '/api/v1/package-purchases',
  // Notifikasi push — milik generator sejak lahir.
  '/api/v1/push',
];

const registry = new OpenAPIRegistry();

const bearer = registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  bearerFormat: 'JWT',
});

/**
 * A client id is a WordPress user id. This is the parameter that silently went stale:
 * it was documented as a string long after the implementation moved to wp_users.
 */
const clientIdParam = z
  .coerce.number()
  .int()
  .positive()
  .openapi({ param: { name: 'id', in: 'path' }, example: 17 });

const problem = {
  description: 'RFC-7807 problem detail',
  content: {
    'application/problem+json': {
      schema: z.object({
        type: z.string(),
        title: z.string(),
        status: z.number().int(),
        detail: z.string().optional(),
      }),
    },
  },
};

const auth = [{ [bearer.name]: [] }];

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients',
  tags: ['clients'],
  summary: 'List clients',
  description:
    'Patients from `wp_users` carrying the `kiviCare_patient` capability. Scoped to the ' +
    "actor's clinic unless the actor is a SUPER_ADMIN.",
  security: auth,
  request: { query: listClientsQuerySchema },
  responses: {
    200: {
      description: 'Paginated clients',
      content: { 'application/json': { schema: clientListResponseSchema } },
    },
    401: problem,
    403: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/clients',
  tags: ['clients'],
  summary: 'Register a client',
  description:
    'Creates a WordPress user with the `kiviCare_patient` capability via the ' +
    'praktiqu-endpoint plugin, so KiviCare\'s `kc_patient_save` listeners fire and the ' +
    'welcome email is sent.',
  security: auth,
  request: {
    body: { content: { 'application/json': { schema: createClientSchema } }, required: true },
  },
  responses: {
    201: {
      description: 'Created',
      content: { 'application/json': { schema: clientDetailResponseSchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    409: { ...problem, description: 'Email already registered' },
    422: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients/{id}',
  tags: ['clients'],
  summary: 'Get a client',
  security: auth,
  request: { params: z.object({ id: clientIdParam }) },
  responses: {
    200: {
      description: 'The client',
      content: { 'application/json': { schema: clientDetailResponseSchema } },
    },
    400: { ...problem, description: 'Non-numeric client id' },
    401: problem,
    403: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/v1/clients/{id}',
  tags: ['clients'],
  summary: 'Update a client',
  description: 'Editable fields depend on the actor role; unpermitted fields return 403.',
  security: auth,
  request: {
    params: z.object({ id: clientIdParam }),
    body: { content: { 'application/json': { schema: updateClientSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'Updated',
      content: { 'application/json': { schema: clientDetailResponseSchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/clients/{id}',
  tags: ['clients'],
  summary: 'Archive a client',
  description: 'Soft delete. The client must already be INACTIVE.',
  security: auth,
  request: { params: z.object({ id: clientIdParam }) },
  responses: {
    200: {
      description: 'Archived',
      content: { 'application/json': { schema: clientDetailResponseSchema } },
    },
    400: { ...problem, description: 'Invalid status transition' },
    401: problem,
    403: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/v1/clients/{id}/status',
  tags: ['clients'],
  summary: 'Change client status',
  description: 'SUPER_ADMIN or CLINIC_ADMIN only.',
  security: auth,
  request: {
    params: z.object({ id: clientIdParam }),
    body: { content: { 'application/json': { schema: updateStatusSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'Updated',
      content: { 'application/json': { schema: clientDetailResponseSchema } },
    },
    400: { ...problem, description: 'Invalid status transition' },
    401: problem,
    403: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients/{id}/statistics',
  tags: ['clients'],
  summary: 'Client session statistics',
  description: 'Counts the client’s KiviCare appointments.',
  security: auth,
  request: { params: z.object({ id: clientIdParam }) },
  responses: {
    200: {
      description: 'Statistics',
      content: { 'application/json': { schema: z.object({ data: clientStatisticsSchema }) } },
    },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
  },
});

const bulkIds = z
  .array(z.coerce.number().int().positive())
  .min(1)
  .describe('WordPress user ids');

registry.registerPath({
  method: 'post',
  path: '/api/v1/clients/bulk/delete',
  tags: ['clients'],
  summary: 'Bulk archive clients',
  security: auth,
  request: {
    body: {
      content: { 'application/json': { schema: z.object({ ids: bulkIds }) } },
      required: true,
    },
  },
  responses: {
    200: {
      description: 'How many were archived',
      content: { 'application/json': { schema: z.object({ count: z.number().int() }) } },
    },
    401: problem,
    403: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/clients/bulk/status',
  tags: ['clients'],
  summary: 'Bulk set client status',
  security: auth,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({ ids: bulkIds, status: clientStatusSchema }),
        },
      },
      required: true,
    },
  },
  responses: {
    200: {
      description: 'How many were updated',
      content: { 'application/json': { schema: z.object({ count: z.number().int() }) } },
    },
    401: problem,
    403: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients/export',
  tags: ['clients'],
  summary: 'Export clients',
  security: auth,
  request: {
    query: z.object({
      clinicId: z.coerce.number().int().positive().optional(),
      status: clientStatusSchema.optional(),
    }),
  },
  responses: {
    200: {
      description: 'All matching clients',
      content: { 'application/json': { schema: z.object({ data: z.array(clientListResponseSchema.shape.data.element) }) } },
    },
    401: problem,
    403: problem,
  },
});

/**
 * The remaining three routes in this group. They are registered even though nothing
 * about them changed, because this generator DELETES every `/api/v1/clients*` path
 * before re-adding — so a route left unregistered would silently disappear from the
 * spec. Owning a prefix means owning all of it.
 */

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients/{id}/custom-fields',
  tags: ['clients'],
  summary: 'Get a client’s custom field values',
  security: auth,
  request: { params: z.object({ id: clientIdParam }) },
  responses: {
    200: {
      description: 'Field definitions with their values',
      content: {
        'application/json': {
          schema: z.object({
            items: z.array(
              z.object({
                fieldId: z.union([z.string(), z.number()]),
                label: z.string().optional(),
                type: z.string().optional(),
                value: z.unknown().nullable(),
              }),
            ),
          }),
        },
      },
    },
    401: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/v1/clients/{id}/custom-fields',
  tags: ['clients'],
  summary: 'Set a client’s custom field values',
  security: auth,
  request: {
    params: z.object({ id: clientIdParam }),
    body: {
      content: {
        'application/json': {
          schema: z.object({
            values: z.array(
              z.object({ fieldId: z.union([z.string(), z.number()]), value: z.unknown() }),
            ),
          }),
        },
      },
      required: true,
    },
  },
  responses: {
    200: { description: 'Saved', content: { 'application/json': { schema: z.object({}).passthrough() } } },
    401: problem,
    404: problem,
    422: problem,
  },
});

for (const path of [
  '/api/v1/clients/{id}/resend-credentials',
  '/api/v1/clients/bulk/resend-credentials',
] as const) {
  registry.registerPath({
    method: 'post',
    path,
    tags: ['clients'],
    summary: 'Resend client credentials',
    // Documented as it actually behaves: both handlers return 501 unconditionally.
    description: 'Not implemented — the handler returns 501.',
    security: auth,
    ...(path.includes('{id}') ? { request: { params: z.object({ id: clientIdParam }) } } : {}),
    responses: { 501: { ...problem, description: 'Not implemented' } },
  });
}

/* ------------------------------------------------------------------ */
/* Merge into the existing spec                                        */
/* ------------------------------------------------------------------ */

/* ==================================================================== */
/* Session notes — a note IS a KiviCare encounter (E3)                  */
/* ==================================================================== */

/**
 * A note id is an encounter id (`wp_kc_patient_encounters.id`). It was documented as a
 * cuid; that stopped being true when notes became encounters.
 */
const noteIdParam = z
  .coerce.number()
  .int()
  .positive()
  .openapi({ param: { name: 'id', in: 'path' }, example: 91 });

const sessionNoteSchema = z.object({
  id: z.number().int().openapi({ example: 91, description: 'The encounter id.' }),
  sessionId: z.string().openapi({ example: '5150', description: 'wp_kc_appointments.id.' }),
  professionalId: z.string().openapi({ example: '29' }),
  clientId: z.number().int().openapi({ example: 461 }),
  clinicId: z.number().int().openapi({ example: 3 }),
  summary: z.string().openapi({ description: 'Derived on read; there is no stored column.' }),
  content: z.string().openapi({ description: 'Description and entries flattened.' }),
  entries: z.array(sessionNoteEntrySchema),
  status: z.enum(['OPEN', 'CLOSED']).openapi({ description: 'Encounter status 1/0.' }),
  createdAt: z.string().datetime().nullable(),
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/session-notes',
  tags: ['session-notes'],
  summary: 'List session notes',
  description:
    'Notes are KiviCare encounters. A PROFESSIONAL sees their own; a CLINIC_ADMIN sees ' +
    'their clinic\'s. `search` is applied after the read, because the text spans the ' +
    'encounter description plus its medical-history rows and has no single column.',
  security: auth,
  request: { query: listSessionNotesQuerySchema },
  responses: {
    200: {
      description: 'Paginated notes',
      content: {
        'application/json': {
          schema: z.object({
            data: z.array(sessionNoteSchema),
            pagination: z.object({
              currentPage: z.number().int(),
              totalPages: z.number().int(),
              totalItems: z.number().int(),
              itemsPerPage: z.number().int(),
            }),
          }),
        },
      },
    },
    401: problem,
    403: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/session-notes',
  tags: ['session-notes'],
  summary: 'Create a session note',
  description:
    'Creates the KiviCare encounter for the session\'s appointment. **`soap` is gone** — ' +
    'its four fixed sections were ours and no KiviCare view could render them. Use ' +
    '`entries` with KiviCare\'s own types instead.',
  security: auth,
  request: {
    body: { content: { 'application/json': { schema: createSessionNoteSchema } }, required: true },
  },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: sessionNoteSchema } } },
    400: problem,
    401: problem,
    403: problem,
    409: { ...problem, description: 'An encounter already exists for this session' },
    422: { ...problem, description: 'Session has not been attended yet' },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/session-notes/{id}',
  tags: ['session-notes'],
  summary: 'Read a session note',
  security: auth,
  request: { params: z.object({ id: noteIdParam }) },
  responses: {
    200: { description: 'The note', content: { 'application/json': { schema: sessionNoteSchema } } },
    401: problem,
    403: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/v1/session-notes/{id}',
  tags: ['session-notes'],
  summary: 'Update a session note',
  description: 'Entries are REPLACED, not appended, so a retried request cannot duplicate them.',
  security: auth,
  request: {
    params: z.object({ id: noteIdParam }),
    body: { content: { 'application/json': { schema: updateSessionNoteSchema } }, required: true },
  },
  responses: {
    200: { description: 'Updated', content: { 'application/json': { schema: sessionNoteSchema } } },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    409: { ...problem, description: 'Note is closed, or the session is no longer editable' },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/session-notes/{id}/close',
  tags: ['session-notes'],
  summary: 'Close a session note',
  description:
    'Closes the encounter, which fires KiviCare\'s `kc_encounter_closed` listener — the ' +
    'one that mails the patient their notes and prescription. Idempotent.',
  security: auth,
  request: { params: z.object({ id: noteIdParam }) },
  responses: {
    200: { description: 'Closed', content: { 'application/json': { schema: sessionNoteSchema } } },
    401: problem,
    403: problem,
    404: problem,
  },
});

/* ==================================================================== */
/* Intervention plans — a plan IS the same encounter (E4)               */
/* ==================================================================== */

const planIdParam = z
  .coerce.number()
  .int()
  .positive()
  .openapi({ param: { name: 'id', in: 'path' }, example: 91 });

const itemIdParam = z
  .coerce.number()
  .int()
  .positive()
  .openapi({ param: { name: 'itemId', in: 'path' }, example: 700 });

const recommendationItemSchema = z.object({
  id: z.number().int().openapi({ example: 700, description: 'wp_kc_prescription.id.' }),
  interventionPlanId: z.number().int().openapi({ example: 91 }),
  description: z.string(),
  frequency: z.string().nullable(),
  durationDays: z
    .number()
    .int()
    .nullable()
    .openapi({
      description:
        'Null when the clinician typed words rather than a number — KiviCare stores ' +
        'this as free text, and only a plain integer round-trips.',
    }),
  instructions: z.string().nullable(),
  status: z.enum(['ACTIVE', 'COMPLETED']),
  completedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime().nullable(),
});

const interventionPlanSchema = z.object({
  id: z.number().int().openapi({ example: 91, description: 'The encounter id.' }),
  sessionId: z.string().openapi({ example: '5150' }),
  professionalId: z.string().openapi({ example: '29' }),
  clientId: z.string().openapi({ example: '461' }),
  status: z
    .enum(['ACTIVE', 'COMPLETED'])
    .openapi({ description: 'Derived from the items. An empty plan is ACTIVE.' }),
  createdAt: z.string().datetime().nullable(),
  items: z.array(recommendationItemSchema),
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/intervention-plans',
  tags: ['intervention-plans'],
  summary: 'List intervention plans',
  description:
    'Page-based. `nextCursor` is gone: encounters have no stable cursor, and the old ' +
    'one was an `intervention_plans` cuid that no longer exists.',
  security: auth,
  request: { query: ListPlansQuery },
  responses: {
    200: {
      description: 'Plans',
      content: {
        'application/json': {
          schema: z.object({
            plans: z.array(interventionPlanSchema),
            total: z.number().int(),
            page: z.number().int(),
            limit: z.number().int(),
          }),
        },
      },
    },
    401: problem,
    403: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/intervention-plans',
  tags: ['intervention-plans'],
  summary: 'Create an intervention plan',
  description:
    'A plan and a session note are two views of the SAME encounter. If a note already ' +
    'exists for this session the encounter is REUSED rather than refused; 409 is ' +
    'reserved for a plan that already carries recommendations.',
  security: auth,
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            sessionId: z.string().regex(/^\d+$/).openapi({ example: '5150' }),
            clientId: z.string().openapi({ example: '461' }),
          }),
        },
      },
      required: true,
    },
  },
  responses: {
    201: {
      description: 'Created or reused',
      content: { 'application/json': { schema: interventionPlanSchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    404: { ...problem, description: 'Session not found' },
    409: { ...problem, description: 'A plan with recommendations already exists' },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/intervention-plans/{id}',
  tags: ['intervention-plans'],
  summary: 'Read an intervention plan',
  security: auth,
  request: { params: z.object({ id: planIdParam }) },
  responses: {
    200: {
      description: 'The plan',
      content: { 'application/json': { schema: interventionPlanSchema } },
    },
    401: problem,
    403: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/intervention-plans/{id}/items',
  tags: ['intervention-plans'],
  summary: 'Add a recommendation',
  description:
    'Stored as a `wp_kc_prescription` row. The plugin route replaces the whole set, so ' +
    'existing items are resent with the new one appended — a retry cannot duplicate them.',
  security: auth,
  request: {
    params: z.object({ id: planIdParam }),
    body: { content: { 'application/json': { schema: AddItemInput } }, required: true },
  },
  responses: {
    201: {
      description: 'Created',
      content: { 'application/json': { schema: recommendationItemSchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'patch',
  path: '/api/v1/intervention-plans/{id}/items/{itemId}/complete',
  tags: ['intervention-plans'],
  summary: 'Mark a recommendation complete',
  description:
    'Only the owning client. Completion is stored in `wp_kc_custom_fields_data` under a ' +
    'PraktiQU-namespaced module type; the prescription row itself is never rewritten, ' +
    'because KiviCare owns it. Idempotent.',
  security: auth,
  request: { params: z.object({ id: planIdParam, itemId: itemIdParam }) },
  responses: {
    200: {
      description: 'Completed',
      content: { 'application/json': { schema: recommendationItemSchema } },
    },
    401: problem,
    403: problem,
    404: problem,
  },
});

/* ==================================================================== */
/* Services — a service is a wp_kc_service_doctor_mapping row (Tasks 4-11) */
/* ==================================================================== */

/**
 * A service id is a `wp_kc_service_doctor_mapping.id`. Following the same shape as
 * `clientIdParam`/`noteIdParam`/`planIdParam` above: without the `.openapi({ param })`
 * annotation, zod-to-openapi v7 does not reliably recognise a bare
 * `z.object({ id: z.coerce.number()... })` as a named path parameter.
 */
const serviceIdParam = z
  .coerce.number()
  .int()
  .positive()
  .openapi({ param: { name: 'id', in: 'path' }, example: 42 });

registry.registerPath({
  method: 'get',
  path: '/api/v1/service-categories',
  tags: ['services'],
  summary: 'List service categories',
  description:
    'The `service_type` rows of `wp_kc_static_data`. `categoryId` on POST /api/v1/services ' +
    'points at one of these, and its `value` becomes `wp_kc_services.type`. Built-in rows ' +
    '(`clinicId: null`) are shown to everyone; a row a clinic typed itself (POST/PUT ' +
    '/api/v1/services with `categoryName`) only to that clinic: super admin sees all (or one ' +
    'clinic with `clinicId`), a clinic admin their own clinic, a psychologist every active ' +
    'clinic they practise at (or one of them with `clinicId`).',
  security: auth,
  request: {
    query: z.object({
      clinicId: z.coerce.number().int().positive().optional().openapi({ example: 3 }),
    }),
  },
  responses: {
    200: {
      description: 'Service categories',
      content: { 'application/json': { schema: serviceCategoryListSchema } },
    },
    401: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/services',
  tags: ['services'],
  summary: 'List clinic services',
  description:
    'One entry per `wp_kc_service_doctor_mapping` row — a service as offered by one ' +
    "professional at one clinic. Scoped to the actor's clinic for CLINIC_ADMIN and " +
    'RECEPTIONIST, and to their own rows for PROFESSIONAL; `clinicId` and ' +
    '`professionalId` are ignored where the scope already pins them.',
  security: auth,
  request: { query: listServicesQuerySchema },
  responses: {
    200: {
      description: 'Paginated services',
      content: { 'application/json': { schema: serviceListResponseSchema } },
    },
    401: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/services',
  tags: ['services'],
  summary: 'Create a service',
  description:
    'Creates one `wp_kc_services` row — reused when an identical name and type already ' +
    'exist, because the catalogue is global — plus one mapping per professional. ' +
    'SUPER_ADMIN, CLINIC_ADMIN, and a PROFESSIONAL for themselves only, at an active clinic they ' +
    'practise at (`doctorIds` must be their own id; 403 otherwise; 422 `clinic_required` when they ' +
    'practise at several and send no `clinicId`; see docs/api/SERVICES-CRUD-GUIDE.md §6).',
  security: auth,
  request: {
    body: { content: { 'application/json': { schema: createServiceSchema } }, required: true },
  },
  responses: {
    201: {
      description: 'Created',
      content: { 'application/json': { schema: createdServiceSchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    409: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/services/{id}',
  tags: ['services'],
  summary: 'Get one service',
  description: 'A row outside the actor\'s scope answers 404, not 403.',
  security: auth,
  request: { params: z.object({ id: serviceIdParam }) },
  responses: {
    200: {
      description: 'The service',
      content: { 'application/json': { schema: serviceSummarySchema } },
    },
    400: problem,
    401: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/v1/services/{id}',
  tags: ['services'],
  summary: 'Update a service',
  description:
    'Price, duration, telemed flag, status and visibility touch only this mapping row. ' +
    'A rename repoints the mapping at a catalogue row carrying the new name and type — ' +
    'creating one if needed — rather than renaming a row other clinics may share. ' +
    '`doctorIds` and `clinicId` cannot be changed here.' +
    ' `durationOptions`, when sent, is the complete list of extra durations: rows without `id` ' +
    'are created, rows with `id` updated, options not listed removed (422 `duration_option_limit`, ' +
    '`duration_option_duplicate`, `duration_option_not_found`; 409 `duration_option_has_appointments` ' +
    'with `count`). PUT or DELETE on an option row answers 422 `edit_via_parent`.' +
    ' 409 `service_name_taken` when an option name clashes with another service of this professional at this clinic.',
  security: auth,
  request: {
    params: z.object({ id: serviceIdParam }),
    body: { content: { 'application/json': { schema: updateServiceSchema } }, required: true },
  },
  responses: {
    200: {
      description: 'The updated service',
      content: { 'application/json': { schema: serviceSummarySchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    409: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/services/{id}',
  tags: ['services'],
  summary: 'Retire a service',
  description:
    'Sets `status = 0` rather than deleting the row. Answers 409 with a `count` when ' +
    'upcoming, non-cancelled appointments still reference this service and professional.',
  security: auth,
  request: { params: z.object({ id: serviceIdParam }) },
  responses: {
    200: {
      description: 'Retired',
      content: { 'application/json': { schema: deleteServiceResponseSchema } },
    },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    409: problem,
  },
});

const packageIdParam = z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'clx0paket0000000000000001' });

registry.registerPath({
  method: 'get',
  path: '/api/v1/service-packages',
  tags: ['service-packages'],
  summary: 'List session packages',
  description:
    'Paket sesi dalam cakupan peran: psikolog hanya miliknya, admin klinik hanya kliniknya, super admin semua. ' +
    'Paket nonaktif disembunyikan kecuali `includeInactive=true`.',
  security: auth,
  request: { query: listPackagesQuerySchema },
  responses: {
    200: { description: 'Packages', content: { 'application/json': { schema: packageListResponseSchema } } },
    401: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/service-packages',
  tags: ['service-packages'],
  summary: 'Create a session package',
  description:
    'Isi paket berupa mapping layanan (`wp_kc_service_doctor_mapping.id`) milik psikolog dan klinik paket, aktif, ' +
    'boleh tidak publik. 1–10 item, 1–20 sesi per item, total ≤ 20. `price` rupiah ATAU `priceUsd` (klinik ' +
    'internasional berkurs). PROFESSIONAL: untuk dirinya (422 `clinic_required` kalau praktik di beberapa klinik). ' +
    'CLINIC_ADMIN: kliniknya, `doctorId` wajib. SUPER_ADMIN: `doctorId` dan `clinicId` wajib.',
  security: auth,
  request: { body: { content: { 'application/json': { schema: createPackageSchema } }, required: true } },
  responses: {
    201: { description: 'Created', content: { 'application/json': { schema: packageViewSchema } } },
    400: problem,
    401: problem,
    403: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/service-packages/{id}',
  tags: ['service-packages'],
  summary: 'Get one session package',
  description: 'Di luar cakupan peran dijawab 404, bukan 403.',
  security: auth,
  request: { params: z.object({ id: packageIdParam }) },
  responses: {
    200: { description: 'The package', content: { 'application/json': { schema: packageViewSchema } } },
    400: problem,
    401: problem,
    404: problem,
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/v1/service-packages/{id}',
  tags: ['service-packages'],
  summary: 'Update a session package',
  description:
    'Semua field opsional. `items`, kalau dikirim, adalah daftar LENGKAP pengganti. Psikolog dan klinik tidak bisa ' +
    'diubah. Perubahan hanya berlaku untuk pembelian berikutnya.',
  security: auth,
  request: {
    params: z.object({ id: packageIdParam }),
    body: { content: { 'application/json': { schema: updatePackageSchema } }, required: true },
  },
  responses: {
    200: { description: 'The updated package', content: { 'application/json': { schema: packageViewSchema } } },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    422: problem,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/service-packages/{id}',
  tags: ['service-packages'],
  summary: 'Delete a session package',
  description: 'Hapus permanen. Paket yang sudah pernah dibeli dijawab 409 `package_has_purchases`; nonaktifkan lewat PUT.',
  security: auth,
  request: { params: z.object({ id: packageIdParam }) },
  responses: {
    200: { description: 'Deleted', content: { 'application/json': { schema: deletePackageResponseSchema } } },
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    409: problem,
  },
});

const purchaseIdParam = z.string().openapi({ param: { name: 'id', in: 'path' }, example: 'clpembelian000000000000001' });
const scheduleTokenParam = z.string().openapi({ param: { name: 'token', in: 'path' }, example: 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE' });
const rangeQuery = { from: z.string().openapi({ example: '2026-12-10' }), to: z.string().openapi({ example: '2026-12-23' }) };
const json = (schema: z.ZodTypeAny, description: string) => ({ description, content: { 'application/json': { schema } } });

// `locale` runtime memakai `.catch(undefined)` (nilai asing dibuang); zod-to-openapi tidak mengenal ZodCatch.
const createPurchaseDocSchema = createPurchaseSchema.extend({ locale: z.enum(PATIENT_LANGUAGES).optional() });

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/professionals/{id}/packages',
  tags: ['public-packages'],
  summary: 'Public session packages of a professional',
  description:
    'Paket aktif dan publik. Paket disembunyikan kalau salah satu layanannya nonaktif atau sudah dihapus. Layanan ' +
    'tidak publik boleh menjadi isi paket. `usd` dan `paymentMethods` dihitung sama seperti layanan (tanpa pajak).',
  request: { params: z.object({ id: clientIdParam }), query: z.object({ clinicId: z.coerce.number().int().positive().optional() }) },
  responses: { 200: json(publicPackageListResponseSchema, 'Packages'), 400: problem, 404: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/packages/{id}/slots',
  tags: ['public-packages'],
  summary: 'Bookable slots for one package item, before purchase',
  description: 'Aturan slot sama dengan booking publik, dipotong di `lastDate` (60 hari atau masa berlaku, yang lebih awal). Rentang ≤ 31 hari.',
  request: { params: z.object({ id: purchaseIdParam }), query: z.object({ packageItemId: z.string(), ...rangeQuery }) },
  responses: { 200: json(packageSlotsResponseSchema, 'Slots'), 400: problem, 404: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases',
  tags: ['public-packages'],
  summary: 'Buy a session package',
  description:
    '`Idempotency-Key` opsional (replay mengembalikan pembelian yang sama, 200). Jadwal opsional per sesi; janji ' +
    'dibuat PENDING dan dilepas kalau tidak dibayar dalam TTL booking publik. 409 `slot_taken`/`booking_too_soon` dan ' +
    '422 `beyond_validity` menyertakan `packageItemId`, `date`, `startTime`. Tiap sesi checkout di `sessions` membawa ' +
    '`appointmentToken` (nomor register FE).',
  request: {
    headers: z.object({ 'Idempotency-Key': z.string().optional() }),
    body: { content: { 'application/json': { schema: createPurchaseDocSchema } }, required: true },
  },
  responses: {
    200: json(purchaseCreatedResponseSchema, 'Replayed purchase'),
    201: json(purchaseCreatedResponseSchema, 'Created purchase'),
    404: problem,
    409: problem,
    422: problem,
    429: problem,
    503: problem,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases/{id}/payment',
  tags: ['public-packages'],
  summary: 'Open checkout for a package purchase',
  description: 'Satu order WooCommerce, satu baris bernama paket, `source = package`. `token` = token pembayaran dari jawaban pembelian. Token `pt` berumur > 7 hari (atau token lama tanpa waktu terbit setelah 2027-01-15) → 410 `payment_token_expired`.',
  request: {
    params: z.object({ id: purchaseIdParam }),
    body: { content: { 'application/json': { schema: packagePaymentBodySchema } }, required: true },
  },
  responses: { 201: json(packagePaymentResponseSchema, 'Checkout'), 400: problem, 403: problem, 404: problem, 409: problem, 410: problem, 502: problem, 503: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/package-purchases/{id}/payment-status',
  tags: ['public-packages'],
  summary: 'Payment status of a package purchase',
  description: 'Token pembayaran di header `X-Package-Token`. `scheduleToken` hanya terisi setelah pembelian aktif. Token `pt` berumur > 7 hari (atau token lama tanpa waktu terbit setelah 2027-01-15) → 410 `payment_token_expired`.',
  request: { params: z.object({ id: purchaseIdParam }), headers: z.object({ 'X-Package-Token': z.string() }) },
  responses: { 200: json(packagePaymentStatusResponseSchema, 'Status'), 400: problem, 404: problem, 410: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/package-purchases/by-token/{token}',
  tags: ['public-packages'],
  summary: 'A package purchase by its schedule link',
  description: 'Tanpa login. Token tidak dikenal, pembelian batal, atau belum dibayar → 404. expired/completed bisa dibaca.',
  request: { params: z.object({ token: scheduleTokenParam }) },
  responses: { 200: json(purchaseResponseSchema, 'Purchase'), 404: problem, 429: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/public/package-purchases/by-token/{token}/slots',
  tags: ['public-packages'],
  summary: 'Bookable slots for one purchased item',
  request: { params: z.object({ token: scheduleTokenParam }), query: z.object({ purchaseItemId: z.string(), ...rangeQuery }) },
  responses: { 200: json(linkSlotsResponseSchema, 'Slots'), 400: problem, 404: problem, 429: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases/by-token/{token}/sessions',
  tags: ['public-packages'],
  summary: 'Schedule a session from the package quota',
  description:
    'Hanya untuk pembelian `active`. Kuota habis (termasuk dua tab bersamaan) → 409 `quota_exhausted`. Dengan header ' +
    '`X-Praktiqu-Register: 1` (hanya server FE) respons juga membawa `appointmentId`, `appointmentToken`, dan `client` ' +
    'janji yang baru dibuat (nomor register FE); jangan diteruskan ke peramban. Tanpa header ketiganya tidak ada.',
  request: {
    params: z.object({ token: scheduleTokenParam }),
    headers: z.object({ 'X-Praktiqu-Register': z.enum(['1']).optional() }),
    body: { content: { 'application/json': { schema: linkSessionSchema } }, required: true },
  },
  responses: { 201: json(linkScheduledResponseSchema, 'Purchase'), 404: problem, 409: problem, 422: problem, 429: problem, 503: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/public/package-purchases/by-token/{token}/sessions/{appointmentId}/cancel',
  tags: ['public-packages'],
  summary: 'Cancel a package session before the 24-hour cutoff',
  description:
    'Sebelum jam mulai − 24 jam: janji dibatalkan dan kuota kembali. Sesudahnya → 409 `past_cancel_cutoff`. Pembelian ' +
    'expired/completed → 409 `purchase_not_active`.',
  request: {
    params: z.object({ token: scheduleTokenParam, appointmentId: z.coerce.number().int().positive().openapi({ param: { name: 'appointmentId', in: 'path' }, example: 950 }) }),
  },
  responses: { 200: json(purchaseResponseSchema, 'Purchase'), 404: problem, 409: problem, 429: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/internal/package-sessions/reconcile',
  tags: ['internal'],
  summary: 'Hourly reconciliation of package session quota (cron)',
  description:
    'Header `x-cron-secret` = CRON_SECRET. Tanpa CRON_SECRET → 503 (gagal tertutup). `paymentsChecked` = pembelian basi ' +
    'berorder pending/paid yang dicek ke WooCommerce (paling banyak 20 per lari); `paymentsRecovered` = di antaranya yang ' +
    'jadi aktif; `paymentsStuck` = uangnya masuk tapi tidak bisa diaktifkan, periksa manual. `lockedOut: true` = lari lain ' +
    'masih berjalan, tidak ada yang dikerjakan.',
  request: { headers: z.object({ 'x-cron-secret': z.string() }) },
  responses: { 200: json(reconcileResponseSchema, 'Summary'), 401: problem, 500: problem, 503: problem },
});

/* ------------------------------------------------------------------ */
/* Paket sesi fase 3 — API staf (spec 2026-12-18 §2)                   */
/* ------------------------------------------------------------------ */

// Skema dokumen tanpa preprocess/coerce: nilai runtime-nya tetap dari staff-validation.ts.
const staffPurchaseListQueryDocSchema = z.object({
  doctorId: z.number().int().positive().optional(),
  status: z.enum(PURCHASE_STATUSES).optional(),
  refund: z.enum(['needed']).optional(),
  patientId: z.number().int().positive().optional(),
  q: z.string().min(2).max(100).optional(),
  page: z.number().int().min(1).optional(),
  perPage: z.number().int().min(1).max(50).optional(),
});
const STAFF_SCOPE_NOTE =
  'Cakupan sama dengan layanan: super semua, admin dan resepsionis kliniknya, psikolog miliknya, pemilik klinik ' +
  'lewat OWNER_ROUTES. Di luar cakupan → 404 `purchase_not_found`. Akun tanpa tautan WordPress → 403.';

registry.registerPath({
  method: 'get',
  path: '/api/v1/package-purchases',
  tags: ['package-purchases'],
  summary: 'List package purchases (Paket Klien)',
  description: `${STAFF_SCOPE_NOTE} Terbaru dulu. \`q\` mencari nama atau email klien. \`perPage\` ≤ 50 (bawaan 50). 422 \`invalid_query\`.`,
  security: auth,
  request: { query: staffPurchaseListQueryDocSchema },
  responses: { 200: json(staffPurchaseListResponseSchema, 'Purchases'), 401: problem, 403: problem, 422: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/package-purchases/{id}',
  tags: ['package-purchases'],
  summary: 'One package purchase with sessions and refund',
  description: `${STAFF_SCOPE_NOTE} \`refundPreview\` dan \`lastDate\` hanya untuk pembelian active. 400 \`invalid_purchase_id\`.`,
  security: auth,
  request: { params: z.object({ id: purchaseIdParam }) },
  responses: { 200: json(staffPurchaseResponseSchema, 'Purchase'), 400: problem, 401: problem, 403: problem, 404: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/resend-link',
  tags: ['package-purchases'],
  summary: 'Resend the package confirmation email (same link)',
  description:
    'Hanya pembelian active (409 `purchase_not_active`). Tautan yang sama, tidak bisa dicabut. 3 kali per pembelian ' +
    'per jam (429 `resend_rate_limited`, header Retry-After). 400 `invalid_purchase_id`, 422 `client_has_no_email`, 502 `confirmation_email_failed`.',
  security: auth,
  request: { params: z.object({ id: purchaseIdParam }) },
  responses: { 200: json(resendLinkResponseSchema, 'Sent'), 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 429: problem, 502: problem, 503: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/cancel',
  tags: ['package-purchases'],
  summary: 'Cancel a package purchase (admin, super admin)',
  description:
    'pending_payment → batal tanpa refund, janji yang menunggu persetujuan ikut dibatalkan (409 `payment_in_progress` bila ' +
    'pembayaran berjalan). active → batal; sesi yang tidak memakai kuota dibatalkan dan dikembalikan; refund = harga − ' +
    'nilai sesi yang memakai kuota (consumed, sudah check-in/check-out, atau sudah mulai dan pernah terkonfirmasi), ' +
    'NEEDED bila > 0. Janji yang masih PENDING tidak pernah memakai kuota, apa pun jamnya. ' +
    '`meta.failedAppointmentIds` = janji yang gagal dibatalkan lewat plugin (diulang rekonsiliasi). Status lain → 409 ' +
    '`purchase_not_cancellable`. Peran selain admin/super → 403. 503 `purchase_view_failed`: pembelian SUDAH dibatalkan, ' +
    'muat ulang, jangan kirim ulang. 400 `invalid_purchase_id`/`invalid_json`; 422 `validation_failed` (`reason` 3–500 ' +
    'karakter).',
  security: auth,
  request: {
    params: z.object({ id: purchaseIdParam }),
    body: { content: { 'application/json': { schema: cancelPurchaseBodySchema } }, required: true },
  },
  responses: { 200: json(staffCancelResponseSchema, 'Cancelled'), 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 503: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/refund-done',
  tags: ['package-purchases'],
  summary: 'Mark a package refund as done (admin, super admin)',
  description:
    'Hanya bila refundStatus NEEDED (409 `refund_not_needed`). Badan boleh kosong. 503 `purchase_view_failed`: refund ' +
    'SUDAH ditandai selesai, muat ulang, jangan kirim ulang. 400 `invalid_purchase_id`/`invalid_json`; 422 ' +
    '`validation_failed` (`note` ≤ 500, tanpa field lain).',
  security: auth,
  request: {
    params: z.object({ id: purchaseIdParam }),
    body: { content: { 'application/json': { schema: refundDoneBodyDocSchema } }, required: false },
  },
  responses: { 200: json(staffPurchaseResponseSchema, 'Refund done'), 400: problem, 401: problem, 403: problem, 404: problem, 409: problem, 422: problem, 503: problem },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/package-purchases/{id}/slots',
  tags: ['package-purchases'],
  summary: 'Bookable slots for one purchased item (staff)',
  description:
    'Rentang ≤ 31 hari, dipotong di `lastDate`. Kosong bila pembelian tidak active atau layanannya tidak tersedia. Aturan ' +
    'slot publik (termasuk jeda 60 menit). 404 `item_not_found` bila item bukan milik pembelian. 400 `invalid_purchase_id`/' +
    '`invalid_item`/`invalid_range`.',
  security: auth,
  request: { params: z.object({ id: purchaseIdParam }), query: z.object({ purchaseItemId: z.string(), ...rangeQuery }) },
  responses: { 200: json(linkSlotsResponseSchema, 'Slots'), 400: problem, 401: problem, 403: problem, 404: problem, 503: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/package-purchases/{id}/sessions',
  tags: ['package-purchases'],
  summary: 'Schedule a session from the package quota (Janji Manual)',
  description:
    'Langsung BOOKED, tanpa pembayaran dan tanpa persetujuan psikolog; sesi origin `staff`. Tanpa `outsideSchedule`: ' +
    'jam praktik + Google; dengan `outsideSchedule`: masa depan dan tidak bentrok janji. Idempotency-Key opsional ' +
    '(replay 200). 409 `quota_exhausted`/`slot_taken`/`purchase_not_active`; 422 `service_unavailable`/' +
    '`beyond_validity`/`slot_in_past`/`crosses_midnight`. `notes` (≤ 1000) menjadi catatan janji. `appointmentToken` = ' +
    'token janji temu booking publik, untuk nomor register FE. Juga 409 `booking_in_progress` dan ' +
    '`upstream_write_rejected` (plugin menolak, atau janjinya dibatalkan saat dijadwalkan); 422 `validation_failed`/' +
    '`idempotency_key_reused`; 503 `purchase_view_failed`/`session_key_not_recorded` berarti sesi TERSIMPAN: kirim ulang ' +
    'dengan Idempotency-Key yang sama. 503 `upstream_write_failed`/`upstream_misconfigured`/' +
    '`service_unavailable`: plugin atau DB sementara gagal. 400 `invalid_purchase_id`/`invalid_json`/`invalid_idempotency_key`.',
  security: auth,
  request: {
    params: z.object({ id: purchaseIdParam }),
    headers: z.object({ 'Idempotency-Key': z.string().max(IDEMPOTENCY_KEY_MAX).optional() }),
    body: { content: { 'application/json': { schema: staffSessionBodySchema } }, required: true },
  },
  responses: {
    200: json(staffScheduledResponseSchema, 'Replayed'),
    201: json(staffScheduledResponseSchema, 'Scheduled'),
    400: problem,
    401: problem,
    403: problem,
    404: problem,
    409: problem,
    422: problem,
    503: problem,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/clients/{id}/package-quota',
  tags: ['package-purchases'],
  summary: 'Active package quota of a client (Janji Manual)',
  description:
    'Pembelian active dalam cakupan staf dengan item tersedia bersisa > 0, kedaluwarsa paling dulu di atas. Kosong = ' +
    'tidak ada pilihan "Pakai kuota paket". 400 `invalid_client_id`.',
  security: auth,
  request: { params: z.object({ id: clientIdParam }) },
  responses: { 200: json(packageQuotaResponseSchema, 'Quota'), 400: problem, 401: problem, 403: problem },
});

/* ------------------------------------------------------------------ */
/* Notifikasi push (spec 2026-12-24-notifikasi-push §10)               */
/* ------------------------------------------------------------------ */

const PUSH_ROLE_NOTE = 'PROFESSIONAL, CLINIC_ADMIN, dan RECEPTIONIST; peran lain 403.';

registry.registerPath({
  method: 'get',
  path: '/api/v1/push/public-key',
  tags: ['push'],
  summary: 'VAPID public key for Web Push',
  description: `Kunci untuk \`pushManager.subscribe\`. \`null\` selama notifikasi belum dipasang di server. ${PUSH_ROLE_NOTE}`,
  security: auth,
  responses: { 200: json(publicKeyResponseSchema, 'Public key'), 401: problem, 403: problem },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/push/subscriptions',
  tags: ['push'],
  summary: "Save or refresh the caller's device",
  description:
    `Isinya dari \`PushSubscription.toJSON()\`. ${PUSH_ROLE_NOTE} Endpoint yang sama dari akun lain berpindah ke pemanggil; ` +
    'paling banyak 10 perangkat per akun, yang paling lama tidak diperbarui diganti. `test: true` mengirim satu notifikasi ' +
    'uji dan melaporkan hasilnya di `data.test`. 422 `validation_failed` (`p256dh` 65 bita, `auth` 16 bita) atau ' +
    '`push_service_unsupported` (bukan layanan push Google, Apple, Mozilla, atau Microsoft); 503 `push_not_configured`; 400 `invalid_json`.',
  security: auth,
  request: { body: { content: { 'application/json': { schema: subscribeBodySchema } }, required: true } },
  responses: { 200: json(subscribeResponseSchema, 'Saved'), 400: problem, 401: problem, 403: problem, 422: problem, 503: problem },
});

registry.registerPath({
  method: 'delete',
  path: '/api/v1/push/subscriptions/{hash}',
  tags: ['push'],
  summary: "Forget one of the caller's devices",
  description:
    `\`hash\` = sha256 heksadesimal dari \`endpoint\`. ${PUSH_ROLE_NOTE} 204 juga bila perangkatnya sudah tidak ada atau milik ` +
    'orang lain (yang tidak dihapus). 404 bila `hash` bukan 64 digit heksadesimal huruf kecil.',
  security: auth,
  request: { params: z.object({ hash: endpointHashSchema }) },
  responses: { 204: { description: 'Forgotten' }, 401: problem, 403: problem, 404: problem },
});

type Spec = {
  paths?: Record<string, unknown>;
  components?: { schemas?: Record<string, unknown>; securitySchemes?: Record<string, unknown> };
  [k: string]: unknown;
};

const generated = new OpenApiGeneratorV3(registry.definitions).generateComponents() as Spec;
const generatedPaths = new OpenApiGeneratorV3(registry.definitions).generateDocument({
  openapi: '3.0.3',
  info: { title: 'tmp', version: '1' },
}).paths as Record<string, unknown>;

const existing = yaml.load(readFileSync(SPEC_PATH, 'utf8')) as Spec;
const before = yaml.dump(existing, { lineWidth: 110, noRefs: true, sortKeys: false });

existing.paths ??= {};

/**
 * Drop every owned path before re-adding, so a route we delete in code disappears from
 * the spec instead of lingering forever.
 */
for (const path of Object.keys(existing.paths)) {
  if (OWNED_PREFIXES.some((p) => path === p || path.startsWith(p + '/'))) {
    delete existing.paths[path];
  }
}
Object.assign(existing.paths, generatedPaths);

existing.components ??= {};
existing.components.schemas = { ...existing.components.schemas, ...generated.components?.schemas };

// Keep paths in a stable order so diffs stay readable.
existing.paths = Object.fromEntries(
  Object.entries(existing.paths).sort(([a], [b]) => a.localeCompare(b)),
);

const after = yaml.dump(existing, { lineWidth: 110, noRefs: true, sortKeys: false });

if (CHECK_ONLY) {
  if (before !== after) {
    console.error(
      '\x1b[31m✖ docs/api/openapi.yaml is stale.\x1b[0m Run `npm run openapi` and commit the result.',
    );
    process.exit(1);
  }
  console.log('\x1b[32m✔ openapi.yaml is up to date.\x1b[0m');
  process.exit(0);
}

writeFileSync(SPEC_PATH, after);
console.log(
  `\x1b[32m✔\x1b[0m Regenerated ${Object.keys(generatedPaths).length} paths ` +
    `(${OWNED_PREFIXES.join(', ')}) in docs/api/openapi.yaml`,
);
