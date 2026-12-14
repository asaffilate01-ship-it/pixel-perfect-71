import { z } from "zod";

export const marketplaceReadinessSchema = z.strictObject({
  platform: z.enum(["deliveroo", "uber_eats", "just_eat"]),
  intake: z.strictObject({
    state: z.enum(["paused", "needs_setup", "partial", "configured"]),
    configuredStores: z.number().int().min(0).max(100),
  }),
  evidence: z.strictObject({
    state: z.enum([
      "not_permitted",
      "setup_required",
      "unverified",
      "not_configured",
      "paused",
      "waiting",
      "activity_recorded",
      "needs_attention",
      "partial",
    ]),
    registeredStores: z.number().int().min(0).max(100).nullable(),
    commissionedStores: z.number().int().min(0).max(100).nullable(),
    observingStores: z.number().int().min(0).max(100).nullable(),
    storesWithActivity: z.number().int().min(0).max(100).nullable(),
    lastActivityAt: z.iso.datetime({ offset: true }).nullable(),
    limited: z.boolean(),
  }),
});
export type MealDeckMarketplaceReadiness = z.infer<typeof marketplaceReadinessSchema>;

export const courierConfigurationSchema = z.strictObject({
  uberDirectBookingApproval: z.boolean(),
  justEatGoBookingApproval: z.boolean(),
  uberAutomaticDispatchApproval: z.boolean(),
  uberQuotedCheckoutSettingsPresent: z.boolean(),
});
export type MealDeckCourierConfiguration = z.infer<typeof courierConfigurationSchema>;

export const integrationStatusSchema = z
  .strictObject({
    checkedAt: z.iso.datetime(),
    tenantId: z.uuid(),
    locationId: z.uuid(),
    mode: z.enum(["test", "live", "unconfigured"]),
    acceptingOnlineOrders: z.boolean(),
    // Optional for older servers; configuration is not proof of provider or DB commissioning.
    courierConfiguration: courierConfigurationSchema.optional(),
    // Older deployed status handlers still return the original eight checks.
    marketplaces: z
      .array(marketplaceReadinessSchema)
      .length(3)
      .refine((rows) => new Set(rows.map((row) => row.platform)).size === 3)
      .optional(),
    checks: z
      .array(
        z.strictObject({
          id: z.enum([
            "database",
            "stripe",
            "checkout",
            "domain",
            "shared",
            "terminal",
            "email",
            "kitchen",
          ]),
          label: z.string().min(1).max(80),
          state: z.enum(["checked", "configured", "needs_setup", "unverified"]),
          detail: z.string().min(1).max(800),
          settings: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{1,80}$/)).max(12),
        }),
      )
      .length(8),
  })
  .refine((value) => new Set(value.checks.map((check) => check.id)).size === 8);

export type MealDeckIntegrationStatus = z.infer<typeof integrationStatusSchema>;
export type MealDeckIntegrationCheck = MealDeckIntegrationStatus["checks"][number];

export const INTEGRATION_STATE_LABELS = {
  checked: "Checked",
  configured: "Configured",
  needs_setup: "Needs setup",
  unverified: "Not verified",
} as const;
