import prisma from '../db/prisma';
import { createLogger } from '../logger';
import { AppError } from '../middleware/error-handler';
import { menuService } from './menu.service';
import { whatsappConfigService } from './whatsapp-config.service';
import { whatsappProviderService } from './whatsapp-provider.service';
import type { PosPushState } from '@whatres/shared';

const logger = createLogger();

interface PosMenuItem {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  price: number;
  image: string | null;
  available: boolean;
  prepTime: number | null;
  modifiers: { id: string; name: string; price: number }[];
}

interface PosCategory {
  id: string;
  name: string;
  icon: string | null;
  sortOrder: number;
}

interface PosMenuResponse {
  categories: PosCategory[];
  items: PosMenuItem[];
  syncedAt: string;
  totalItems: number;
  totalCategories: number;
}

interface PosBundleOptionGroupItem {
  menuItem: { id: string; name: string };
  extraPrice: number;
}

interface PosBundleAssignment {
  optionGroupId: string;
  quantity: number;
  sortOrder?: number;
  optionGroup: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    items: PosBundleOptionGroupItem[];
  };
}

interface PosBundle {
  id: string;
  name: string;
  description: string | null;
  image: string | null;
  bundlePrice: number | string;
  isActive: boolean;
  categoryId: string;
  optionGroupAssignments: PosBundleAssignment[];
}

interface MenuSyncResult {
  versionId: string;
  itemsCreated: number;
  optionGroupsCreated: number;
  optionsCreated: number;
  categoriesFound: number;
}

/**
 * What a push did. 'sent' also covers OtOrder's 409 (an order with this
 * externalOrderId already exists — an earlier try reached the POS although its
 * reply was lost): never a second order, the POS id is taken from the body.
 */
export type PosPushResult =
  | { status: 'sent'; externalOrderId: string; duplicate: boolean }
  | { status: 'already'; externalOrderId: string }
  | { status: 'not_configured' }
  | { status: 'no_items' };

/**
 * A push that did not reach the POS. `reason` is short, Turkish and safe to
 * show to staff and to store (no response body, no key, no customer data);
 * the full detail goes to the log only.
 */
export class PosPushError extends Error {
  /** `permanent`: the POS refused the order itself (4xx) — a retry would get the same answer. */
  constructor(readonly reason: string, detail: string, readonly permanent = false) {
    super(detail);
    this.name = 'PosPushError';
  }
}

/**
 * A POS answer that a retry cannot change (review 29.11): every 4xx except
 * 408 (request timeout), 409 (already there = success, handled before) and
 * 429 (rate limited). 5xx, network errors and timeouts stay retried.
 */
export function isPermanentPosStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429;
}

// ==================== POS PUSH RETRY (28.11.2026) ====================
// A push that did not reach the POS is retried by the worker (state on the
// order, so a restart loses nothing), staff are told, the panel shows it.
// The customer is never told anything about it.

/** Minutes until the 1st, 2nd and 3rd retry (each after the previous try). */
export const POS_RETRY_DELAYS_MIN = [1, 5, 15] as const;
/** The first push plus the retries. */
export const POS_MAX_ATTEMPTS = 1 + POS_RETRY_DELAYS_MIN.length;
/**
 * A claimed push whose process died mid-way is due again after this. The
 * FIRST push holds it too (review 29.11): setPendingConfirmation writes
 * posPushNextAt = now + this in the same update as the status, so an API
 * restart during the first push leaves the order to the worker.
 */
export const POS_LEASE_MS = 2 * 60_000;
/** A retry this overdue (worker was down) is not sent late: staff enter it by hand. */
const POS_LATE_MS = 30 * 60_000;
/** Never pushed: not submitted yet, cancelled / rejected, or already delivered. */
const POS_SKIP_STATUSES = ['DRAFT', 'CANCELLED', 'DELIVERED'] as const;
/** Prefix of the staff-only SYSTEM notes in the conversation. */
export const POS_NOTE_MARKER = '[pos]';

/** Panel state of the POS push (see PosPushState). */
export function posPushStateOf(order: {
  status?: string | null;
  externalOrderId?: string | null;
  posPushAttempts?: number | null;
  posPushNextAt?: Date | string | null;
  posPushFailedAt?: Date | string | null;
  posPushAcknowledgedAt?: Date | string | null;
}): PosPushState {
  if (order.externalOrderId) return 'ok';
  if (order.status && (POS_SKIP_STATUSES as readonly string[]).includes(order.status)) return 'none';
  // staff pressed "Elle girdim": entered by hand, no more "enter it by hand" badge
  if (order.posPushFailedAt) return order.posPushAcknowledgedAt ? 'none' : 'failed';
  // attempts 0 + posPushNextAt = the first push's lease (being sent): no badge yet
  if (order.posPushNextAt) return order.posPushAttempts === 0 ? 'none' : 'retrying';
  return 'none';
}

function isPermanentFailure(err: unknown): boolean {
  return err instanceof PosPushError && err.permanent;
}

function posFailureReason(err: unknown): string {
  return (err instanceof PosPushError ? err.reason : 'Beklenmeyen hata').slice(0, 300);
}
const POS_NO_ITEMS_REASON = 'Ürünler POS menüsüyle eşleşmedi (menü senkronu gerekebilir)';

/**
 * A notice to the restaurant's notify phones: rich text first, the approved
 * 'order_alert' template as fallback when the 24h window is closed (the
 * template carries only `templateParam`). orderService.notifyStaff delegates
 * here; it lives in this light module so the worker can send the POS-retry
 * notices without loading the whole conversation flow.
 */
export async function notifyStaffPhones(tenantId: string, message: string, templateParam: string): Promise<number> {
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { orderNotifyPhones: true } });
  const phones = tenant?.orderNotifyPhones ?? [];
  if (phones.length === 0) {
    logger.warn({ tenantId }, 'No order notify phones — staff notice not sent');
    return 0;
  }
  const waConfig = await whatsappConfigService.getDecryptedConfig(tenantId);
  if (!waConfig) {
    logger.warn({ tenantId }, 'WhatsApp config not found, staff notice not sent');
    return 0;
  }
  const cfg = { phoneNumberId: waConfig.phoneNumberId, accessToken: waConfig.accessToken };
  let sent = 0;
  for (const phone of phones) {
    try {
      await whatsappProviderService.sendTextWithConfig(phone, message, cfg);
      sent += 1;
    } catch (textErr: unknown) {
      try {
        await whatsappProviderService.sendTemplateWithConfig(
          phone,
          'order_alert',
          'tr',
          [{ type: 'body', parameters: [{ type: 'text', text: templateParam.slice(0, 60) }] }],
          cfg,
        );
        sent += 1;
      } catch (templateErr: unknown) {
        logger.error(
          { tenantId, phone, textError: String(textErr), templateError: String(templateErr) },
          'Staff notice failed via both text and template',
        );
      }
    }
  }
  return sent;
}

export interface PosFailureAlert {
  orderId: string;
  orderNumber: number | null;
  failedAt: string;
  reason: string | null;
}

/** Panel alert window: a failed push older than this no longer rings (the shift has moved on). */
const POS_ALERT_WINDOW_MS = 24 * 60 * 60 * 1000;

export class PosIntegrationService {
  /**
   * Orders whose POS push gave up (all retries failed) in the last 24 h and
   * are still open — the panel shell rings for them on every page (manager
   * 29.11: a tenant without notify phones must not miss them).
   */
  async listPosFailures(tenantId: string, now = new Date()): Promise<PosFailureAlert[]> {
    const rows = await prisma.order.findMany({
      where: {
        tenantId,
        externalOrderId: null,
        posPushFailedAt: { not: null, gte: new Date(now.getTime() - POS_ALERT_WINDOW_MS) },
        posPushAcknowledgedAt: null,
        status: { notIn: [...POS_SKIP_STATUSES] },
      },
      // the NEWEST 20 (review 29.11: 'asc' kept yesterday's and hid a new one)
      orderBy: { posPushFailedAt: 'desc' },
      take: 20,
      select: { id: true, orderNumber: true, posPushFailedAt: true, posPushLastError: true },
    });
    return rows.map((r) => ({
      orderId: r.id,
      orderNumber: r.orderNumber,
      failedAt: (r.posPushFailedAt as Date).toISOString(),
      reason: r.posPushLastError,
    }));
  }

  /**
   * Staff pressed "Elle girdim" on the panel POS band (29.11): the order was
   * entered by hand, the alert stops. Tenant-scoped; only an order whose push
   * gave up and is not in the POS. Pressing it twice is harmless.
   */
  async acknowledgePosFailure(tenantId: string, orderId: string, now = new Date()): Promise<{ acknowledgedAt: string }> {
    const o = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      select: { orderNumber: true, conversationId: true, externalOrderId: true, posPushFailedAt: true, posPushAcknowledgedAt: true },
    });
    if (!o) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
    if (o.posPushAcknowledgedAt) return { acknowledgedAt: new Date(o.posPushAcknowledgedAt).toISOString() };
    if (!o.posPushFailedAt || o.externalOrderId) {
      throw new AppError(400, 'POS_NOT_FAILED', 'This order has no POS failure to acknowledge');
    }
    const r = await prisma.order.updateMany({
      where: { id: orderId, tenantId, externalOrderId: null, posPushFailedAt: { not: null }, posPushAcknowledgedAt: null },
      data: { posPushAcknowledgedAt: now },
    });
    if (r.count === 1) {
      await this.posNote(tenantId, o.conversationId, `Sipariş #${o.orderNumber || 0} panelde «POS'a elle girildi» olarak işaretlendi.`);
    }
    return { acknowledgedAt: now.toISOString() };
  }

  /**
   * Pull menu from POS and sync to WhatRes
   */
  async pullMenu(tenantId: string): Promise<MenuSyncResult> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant?.posApiUrl || !tenant?.posApiKey) {
      throw new Error('POS API ayarları yapılandırılmamış');
    }

    const apiUrl = tenant.posApiUrl.replace(/\/$/, '');
    const locationParam = tenant.posLocationId ? `?locationId=${tenant.posLocationId}` : '';

    // Fetch menu from POS
    const response = await fetch(`${apiUrl}/api/external/menu${locationParam}`, {
      headers: {
        'X-API-Key': tenant.posApiKey,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`POS menü çekme hatası: ${response.status} - ${error}`);
    }

    const menuData: PosMenuResponse = await response.json();

    logger.info(
      { tenantId, categories: menuData.totalCategories, items: menuData.totalItems },
      'POS menü verisi alındı',
    );

    // Create new WhatRes menu version
    const version = await menuService.createVersion(tenantId);

    let itemsCreated = 0;
    let optionGroupsCreated = 0;
    let optionsCreated = 0;

    // Group items by category
    const categoryMap = new Map<string, typeof menuData.items>();
    for (const item of menuData.items) {
      const category = menuData.categories.find((c) => c.id === item.categoryId);
      const categoryName = category?.name || 'Diğer';
      if (!categoryMap.has(categoryName)) {
        categoryMap.set(categoryName, []);
      }
      categoryMap.get(categoryName)!.push(item);
    }

    // Create items for each category
    for (const [categoryName, items] of categoryMap.entries()) {
      for (const posItem of items) {
        // Create menu item
        const createdItem = await prisma.menuItem.create({
          data: {
            tenantId,
            versionId: version.id,
            name: posItem.name,
            description: posItem.description,
            basePrice: posItem.price,
            category: categoryName,
            isActive: posItem.available,
            externalItemId: posItem.id,
            sortOrder: itemsCreated,
          },
        });
        itemsCreated++;

        // Create modifiers as option group + options
        if (posItem.modifiers && posItem.modifiers.length > 0) {
          const group = await prisma.menuOptionGroup.create({
            data: {
              tenantId,
              versionId: version.id,
              name: `${posItem.name} Seçenekleri`,
              type: 'MULTI',
              required: false,
              minSelect: 0,
              maxSelect: posItem.modifiers.length,
            },
          });
          optionGroupsCreated++;

          // Link option group to menu item
          await prisma.menuItemOptionGroup.create({
            data: {
              itemId: createdItem.id,
              groupId: group.id,
              sortOrder: 0,
            },
          });

          // Create options
          for (const mod of posItem.modifiers) {
            await prisma.menuOption.create({
              data: {
                tenantId,
                versionId: version.id,
                groupId: group.id,
                name: mod.name,
                priceDelta: mod.price,
                isActive: true,
              },
            });
            optionsCreated++;
          }
        }

        // Auto-create synonyms for Turkish variations
        const synonyms = this.generateSynonyms(posItem.name);
        for (const phrase of synonyms) {
          await prisma.menuSynonym.create({
            data: {
              tenantId,
              versionId: version.id,
              phrase,
              mapsToItemId: createdItem.id,
              weight: 1,
            },
          });
        }
      }
    }

    // Sync bundle deals as menu items with option groups
    try {
      const bundlesResponse = await fetch(`${apiUrl}/api/bundles`, {
        headers: { 'X-API-Key': tenant.posApiKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(30000),
      });

      if (bundlesResponse.ok) {
        const bundlesData = await bundlesResponse.json() as { bundles: PosBundle[] };
        const bundles = bundlesData.bundles?.filter((b) => b.isActive) || [];

        for (const bundle of bundles) {
          const bundleCat = menuData.categories.find((c) => c.id === bundle.categoryId);
          const catName = bundleCat?.name || 'Paket Menüler';

          const bundleItem = await prisma.menuItem.create({
            data: {
              tenantId,
              versionId: version.id,
              name: bundle.name,
              description: bundle.description,
              basePrice: Number(bundle.bundlePrice),
              category: catName,
              isActive: true,
              externalItemId: bundle.id,
              sortOrder: itemsCreated,
            },
          });
          itemsCreated++;

          for (const assignment of bundle.optionGroupAssignments) {
            const og = assignment.optionGroup;
            if (!og?.items?.length) continue;

            const group = await prisma.menuOptionGroup.create({
              data: {
                tenantId,
                versionId: version.id,
                name: `${og.name} (${assignment.quantity}x)`,
                type: 'MULTI',
                required: true,
                minSelect: assignment.quantity,
                maxSelect: assignment.quantity,
              },
            });
            optionGroupsCreated++;

            await prisma.menuItemOptionGroup.create({
              data: { itemId: bundleItem.id, groupId: group.id, sortOrder: assignment.sortOrder || 0 },
            });

            for (const ogItem of og.items) {
              await prisma.menuOption.create({
                data: {
                  tenantId,
                  versionId: version.id,
                  groupId: group.id,
                  name: ogItem.menuItem.name,
                  priceDelta: ogItem.extraPrice || 0,
                  isActive: true,
                },
              });
              optionsCreated++;
            }
          }

          const synonyms = this.generateSynonyms(bundle.name);
          for (const phrase of synonyms) {
            await prisma.menuSynonym.create({
              data: { tenantId, versionId: version.id, phrase, mapsToItemId: bundleItem.id, weight: 2 },
            });
          }
        }

        logger.info({ tenantId, bundleCount: bundles.length }, 'POS bundle menüler senkronize edildi');
      }
    } catch (bundleErr) {
      logger.warn({ error: bundleErr }, 'POS bundle sync skipped (endpoint not available)');
    }

    // Publish the new version
    await menuService.publishVersion(tenantId, version.id);

    // Update last sync timestamp and hash
    const hashResponse = await fetch(`${apiUrl}/api/external/menu/hash`, {
      headers: { 'X-API-Key': tenant.posApiKey },
      signal: AbortSignal.timeout(10000),
    });
    const hashData = hashResponse.ok ? await hashResponse.json() : null;

    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        posLastMenuSync: new Date(),
        posMenuHash: hashData?.hash || null,
      },
    });

    logger.info(
      { tenantId, versionId: version.id, itemsCreated, optionGroupsCreated, optionsCreated },
      'POS menü senkronizasyonu tamamlandı',
    );

    return {
      versionId: version.id,
      itemsCreated,
      optionGroupsCreated,
      optionsCreated,
      categoriesFound: categoryMap.size,
    };
  }

  /**
   * Check if POS menu has changed since last sync
   */
  async checkMenuChanged(tenantId: string): Promise<boolean> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant?.posApiUrl || !tenant?.posApiKey) {
      return false;
    }

    try {
      const apiUrl = tenant.posApiUrl.replace(/\/$/, '');
      const response = await fetch(`${apiUrl}/api/external/menu/hash`, {
        headers: { 'X-API-Key': tenant.posApiKey },
        signal: AbortSignal.timeout(10000),
      });

      if (!response.ok) return false;

      const data = await response.json();
      return data.hash !== tenant.posMenuHash;
    } catch {
      return false;
    }
  }

  /**
   * Push a WhatRes order to POS. Throws PosPushError when it did not reach
   * the POS (network, timeout, non-2xx other than 409).
   */
  async pushOrder(tenantId: string, orderId: string): Promise<PosPushResult> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant?.posApiUrl || !tenant?.posApiKey) {
      logger.warn({ tenantId }, 'POS entegrasyonu yapılandırılmamış, sipariş gönderilmiyor');
      return { status: 'not_configured' };
    }

    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: { items: true },
    });

    if (!order) {
      throw new Error('Order not found');
    }

    // Already pushed?
    if (order.externalOrderId) {
      logger.info({ tenantId, orderId, externalOrderId: order.externalOrderId }, 'Sipariş zaten POS\'a gönderilmiş');
      return { status: 'already', externalOrderId: order.externalOrderId };
    }

    // Map WhatRes items to POS format
    const items = [];
    for (const item of order.items) {
      // Find the menu item to get its externalItemId
      const menuItem = await prisma.menuItem.findFirst({
        where: { id: item.menuItemId, tenantId },
      });

      if (!menuItem?.externalItemId) {
        logger.warn(
          { tenantId, orderId, menuItemId: item.menuItemId, menuItemName: item.menuItemName },
          'Menu item externalItemId bulunamadı, atlaniyor',
        );
        continue;
      }

      // Parse modifiers
      const modifiers: string[] = [];
      if (item.optionsJson) {
        const options = item.optionsJson as any;
        if (Array.isArray(options)) {
          for (const opt of options) {
            if (typeof opt === 'string') {
              modifiers.push(opt);
            } else if (opt?.name) {
              modifiers.push(opt.name);
            }
          }
        }
      }

      items.push({
        menuItemId: menuItem.externalItemId,
        quantity: item.qty,
        modifiers,
        notes: item.notes || undefined,
      });
    }

    if (items.length === 0) {
      logger.warn({ tenantId, orderId }, 'Hiçbir ürün eşleştirilemedi, sipariş gönderilmiyor');
      return { status: 'no_items' };
    }

    const apiUrl = tenant.posApiUrl.replace(/\/$/, '');

    const payload = {
      externalOrderId: order.id,
      type: order.deliveryType === 'PICKUP' ? 'TAKEAWAY' : 'DELIVERY',
      customerName: order.customerName || undefined,
      customerPhone: order.customerPhone || undefined,
      customerAddress: order.deliveryAddress || undefined,
      notes: order.notes || undefined,
      // Sesli asistan siparişleri not imzasıyla ayrışır — whatres Order'da
      // kaynak kolonu yok, şema değişikliğine değmeyecek kadar dar bir ihtiyaç.
      // startsWith: müşteri serbest metni notes'a EKLENEBİLİYOR ama başa geçemez;
      // sesli hattın notu her zaman [VOICE] ile başlar.
      source: order.notes?.startsWith('[VOICE]') ? 'VOICE' : 'WHATSAPP',
      items,
      // locationId is auto-resolved from IntegrationPartner in POS API
      discount: order.discountAmount ? Number(order.discountAmount) : undefined,
    };

    let response: Response;
    try {
      response = await fetch(`${apiUrl}/api/external/orders`, {
        method: 'POST',
        headers: {
          'X-API-Key': tenant.posApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      const name = (err as { name?: string })?.name;
      const timeout = name === 'TimeoutError' || name === 'AbortError';
      logger.error({ tenantId, orderId, error: String(err) }, 'POS sipariş gönderme hatası (bağlantı)');
      throw new PosPushError(timeout ? 'POS yanıt vermedi (zaman aşımı)' : 'POS sunucusuna bağlanılamadı', String(err));
    }

    // 409 = OtOrder already has an order with this externalOrderId (an
    // earlier try got through): success, the body names the POS order.
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as { orderId?: unknown; orderNumber?: unknown } | null;
      const posOrderId = body?.orderId != null && body.orderId !== '' ? String(body.orderId) : null;
      if (!posOrderId) {
        logger.warn({ tenantId, orderId }, 'POS 409 yanıtında orderId yok — sipariş POS\'ta var sayıldı');
      }
      // Without an id the WhatRes id stands in: the order must count as sent
      // (a retry would only get 409 again; a hand entry would be a duplicate).
      const externalOrderId = posOrderId ?? orderId;
      await prisma.order.updateMany({
        where: { id: orderId, tenantId, externalOrderId: null },
        data: { externalOrderId, posPushNextAt: null },
      });
      logger.info(
        { tenantId, orderId, posOrderId: externalOrderId, posOrderNumber: body?.orderNumber },
        'Sipariş POS\'ta zaten vardı (409) — çift sipariş açılmadı',
      );
      return { status: 'sent', externalOrderId, duplicate: true };
    }

    if (!response.ok) {
      const error = await response.text().catch(() => '');
      logger.error({ tenantId, orderId, status: response.status, error }, 'POS sipariş gönderme hatası');
      throw new PosPushError(
        `POS hata döndü (HTTP ${response.status})`,
        `POS sipariş hatası: ${response.status} - ${error}`,
        isPermanentPosStatus(response.status),
      );
    }

    const result = (await response.json().catch(() => null)) as { orderId?: unknown; orderNumber?: unknown } | null;
    if (result?.orderId == null || result.orderId === '') {
      // 2xx but no id: the POS took it; same stand-in as for 409.
      logger.warn({ tenantId, orderId, status: response.status }, 'POS yanıtında orderId yok');
    }
    const externalOrderId = result?.orderId != null && result.orderId !== '' ? String(result.orderId) : orderId;

    // Save POS orderId (and end the first push's lease / a retry's schedule)
    await prisma.order.update({
      where: { id: orderId },
      data: { externalOrderId, posPushNextAt: null },
    });

    logger.info(
      { tenantId, orderId, posOrderId: externalOrderId, posOrderNumber: result?.orderNumber },
      'Sipariş POS\'a başarıyla gönderildi',
    );
    return { status: 'sent', externalOrderId, duplicate: false };
  }

  // ==================== POS PUSH + RETRY ====================

  /**
   * The first push (order just submitted). Not reached → attempts 1, the
   * first retry 1 min later, one staff notice, a SYSTEM note.
   */
  async pushOrderWithRetry(tenantId: string, orderId: string, now = new Date()): Promise<void> {
    let reason: string;
    let permanent = false;
    try {
      const r = await this.pushOrder(tenantId, orderId);
      if (r.status === 'sent') {
        await this.warnIfCancelledAfterPush(tenantId, orderId);
        return;
      }
      if (r.status === 'already') {
        // Already in the POS: the first push's lease is over.
        await prisma.order.updateMany({
          where: { id: orderId, tenantId, posPushAttempts: 0, posPushNextAt: { not: null } },
          data: { posPushNextAt: null },
        });
        return;
      }
      if (r.status !== 'no_items') return; // no POS: nothing was written, nothing to write
      reason = POS_NO_ITEMS_REASON;
    } catch (err) {
      reason = posFailureReason(err);
      permanent = isPermanentFailure(err);
    }
    if (permanent) {
      // The POS refused the order (4xx): no retry, staff enter it by hand now.
      const gaveUp = await prisma.order.updateMany({
        where: { id: orderId, tenantId, externalOrderId: null, posPushAttempts: 0 },
        data: { posPushAttempts: 1, posPushNextAt: null, posPushFailedAt: now, posPushLastError: reason },
      });
      if (gaveUp.count !== 1) return;
      const o = await prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { orderNumber: true, conversationId: true } });
      if (o) await this.reportPosGaveUp(tenantId, orderId, o.conversationId, o.orderNumber, reason, true);
      return;
    }
    const recorded = await prisma.order.updateMany({
      where: { id: orderId, tenantId, externalOrderId: null, posPushAttempts: 0 },
      data: {
        posPushAttempts: 1,
        posPushNextAt: new Date(now.getTime() + POS_RETRY_DELAYS_MIN[0] * 60_000),
        posPushLastError: reason,
        posPushFailedAt: null,
      },
    });
    if (recorded.count !== 1) return;
    const order = await prisma.order.findFirst({
      where: { id: orderId, tenantId },
      select: { orderNumber: true, conversationId: true },
    });
    if (!order) return;
    await this.reportFirstFailure(tenantId, orderId, order.conversationId, order.orderNumber, reason);
  }

  /** The first push did not reach the POS: one SYSTEM note, one staff notice ("will retry"). */
  private async reportFirstFailure(
    tenantId: string,
    orderId: string,
    conversationId: string,
    orderNumber: number | null,
    reason: string,
  ): Promise<void> {
    const no = orderNumber || 0;
    logger.warn({ tenantId, orderId, reason }, 'POS push failed — retry scheduled');
    await this.posNote(
      tenantId,
      conversationId,
      `Sipariş #${no} POS'a ulaşmadı (${reason}). ${POS_RETRY_DELAYS_MIN[0]} dk sonra otomatik yeniden denenecek (en çok ${POS_RETRY_DELAYS_MIN.length} kez, ${POS_RETRY_DELAYS_MIN.join(' / ')} dk arayla).`,
    );
    await notifyStaffPhones(
      tenantId,
      `*POS'A ULAŞMADI #${no}*\n\nSipariş POS'a gönderilemedi: ${reason}.\nSistem ${POS_RETRY_DELAYS_MIN[0]} dakika sonra otomatik olarak yeniden deneyecek (en çok ${POS_RETRY_DELAYS_MIN.length} kez); yine olmazsa ayrıca haber verilecek.\nÇift kayıt olmaması için şimdilik POS'a elle girmeyin.`,
      `#${no} POS'a ulasmadi, yeniden deneniyor`,
    ).catch((error) => logger.warn({ error, tenantId, orderId }, 'POS failure staff notice failed'));
  }

  /**
   * Worker tick: retries every due push. Claimed with a conditional
   * updateMany on the attempt count, so two workers never push the same
   * order twice. Returns what happened.
   * `now`: a fixed time (tests) or a clock; by default every order gets its
   * OWN `new Date()` (review 29.11): a tick that waited on slow pushes must
   * not date the later orders' lease / next retry from its start.
   */
  async retryPosPushes(now: Date | (() => Date) = () => new Date()): Promise<{ sent: number; rescheduled: number; failed: number }> {
    const clock = typeof now === 'function' ? now : () => now;
    const out = { sent: 0, rescheduled: 0, failed: 0 };
    const tickStart = clock();
    const due = await prisma.order.findMany({
      where: {
        externalOrderId: null,
        posPushFailedAt: null,
        posPushNextAt: { lte: tickStart },
        status: { notIn: [...POS_SKIP_STATUSES] },
        tenant: { posApiUrl: { not: null }, posApiKey: { not: null } },
      },
      orderBy: { posPushNextAt: 'asc' },
      take: 50,
      select: { id: true, tenantId: true, orderNumber: true, conversationId: true, posPushAttempts: true, posPushNextAt: true },
    });
    for (const o of due) {
      try {
        await this.retryOne(o, clock(), out);
      } catch (error) {
        // One order's DB error never blocks the others; it stays due.
        logger.error({ error, tenantId: o.tenantId, orderId: o.id }, 'POS push retry tick failed for an order');
      }
    }
    return out;
  }

  private async retryOne(
    o: { id: string; tenantId: string; orderNumber: number | null; conversationId: string; posPushAttempts: number; posPushNextAt: Date | null },
    now: Date,
    out: { sent: number; rescheduled: number; failed: number },
  ): Promise<void> {
    const attempts = o.posPushAttempts;
    const claimWhere = {
      id: o.id,
      tenantId: o.tenantId,
      externalOrderId: null,
      posPushFailedAt: null,
      posPushAttempts: attempts,
      posPushNextAt: { lte: now },
      status: { notIn: [...POS_SKIP_STATUSES] },
    };
    const overdue = !!o.posPushNextAt && now.getTime() - new Date(o.posPushNextAt).getTime() > POS_LATE_MS;
    if (attempts >= POS_MAX_ATTEMPTS || overdue) {
      // Out of tries (a worker died during the last one) or far too late.
      const gaveUp = await prisma.order.updateMany({
        where: claimWhere,
        data: {
          posPushNextAt: null,
          posPushFailedAt: now,
          ...(overdue ? { posPushLastError: 'Yeniden deneme zamanında yapılamadı' } : {}),
        },
      });
      if (gaveUp.count === 1) {
        out.failed += 1;
        await this.reportPosGaveUp(o.tenantId, o.id, o.conversationId, o.orderNumber, overdue ? 'Yeniden deneme zamanında yapılamadı' : null);
      }
      return;
    }
    // Claim: only the process whose write changed the row pushes.
    const claimed = await prisma.order.updateMany({
      where: claimWhere,
      data: { posPushAttempts: attempts + 1, posPushNextAt: new Date(now.getTime() + POS_LEASE_MS) },
    });
    if (claimed.count !== 1) return;
    const retryNo = attempts; // attempts 1 → the 1st retry
    let reason: string;
    let permanent = false;
    try {
      const r = await this.pushOrder(o.tenantId, o.id);
      if (r.status === 'sent' || r.status === 'already') {
        await prisma.order.updateMany({
          where: { id: o.id, tenantId: o.tenantId },
          data: { posPushNextAt: null, posPushLastError: null, posPushFailedAt: null },
        });
        out.sent += 1;
        await this.posNote(
          o.tenantId,
          o.conversationId,
          retryNo === 0
            ? `Sipariş #${o.orderNumber || 0} POS'a ulaştı (yarım kalan ilk gönderim tamamlandı).`
            : `Sipariş #${o.orderNumber || 0} POS'a ulaştı (${retryNo}. yeniden denemede).`,
        );
        if (r.status === 'sent') await this.warnIfCancelledAfterPush(o.tenantId, o.id);
        return;
      }
      if (r.status === 'not_configured') {
        // POS settings removed meanwhile: nothing left to retry.
        await prisma.order.updateMany({ where: { id: o.id, tenantId: o.tenantId }, data: { posPushNextAt: null } });
        return;
      }
      reason = POS_NO_ITEMS_REASON;
    } catch (err) {
      reason = posFailureReason(err);
      permanent = isPermanentFailure(err);
    }
    const mine = { id: o.id, tenantId: o.tenantId, externalOrderId: null, posPushAttempts: attempts + 1 };
    if (permanent || attempts + 1 >= POS_MAX_ATTEMPTS) {
      const last = await prisma.order.updateMany({
        where: mine,
        data: { posPushNextAt: null, posPushFailedAt: now, posPushLastError: reason },
      });
      if (last.count === 1) {
        out.failed += 1;
        await this.reportPosGaveUp(o.tenantId, o.id, o.conversationId, o.orderNumber, reason, permanent);
      }
    } else {
      await prisma.order.updateMany({
        where: mine,
        data: {
          posPushNextAt: new Date(now.getTime() + POS_RETRY_DELAYS_MIN[attempts] * 60_000),
          posPushLastError: reason,
        },
      });
      out.rescheduled += 1;
      if (attempts === 0) {
        // The first push was cut off (API restart) and this was it: the first-failure notice.
        await this.reportFirstFailure(o.tenantId, o.id, o.conversationId, o.orderNumber, reason);
      } else {
        logger.warn({ tenantId: o.tenantId, orderId: o.id, retryNo, reason }, 'POS push retry failed — rescheduled');
      }
    }
  }

  /** Every retry failed: staff enter it by hand; a SYSTEM note. Nothing to the customer. */
  private async reportPosGaveUp(
    tenantId: string,
    orderId: string,
    conversationId: string,
    orderNumber: number | null,
    reason: string | null,
    refused = false,
  ): Promise<void> {
    const no = orderNumber || 0;
    const why = reason ? ` (${reason})` : '';
    logger.error({ tenantId, orderId, reason, refused }, 'POS push gave up — staff must enter the order by hand');
    await this.posNote(
      tenantId,
      conversationId,
      refused
        ? `Sipariş #${no} POS tarafından kabul edilmedi${why}; yeniden denenmeyecek. Personele «siparişi POS'a elle girin» bildirimi gönderildi.`
        : `Sipariş #${no} POS'a ulaşmadı${why}; yeniden denemeler de başarısız. Personele «siparişi POS'a elle girin» bildirimi gönderildi.`,
    );
    await notifyStaffPhones(
      tenantId,
      refused
        ? `*POS'A ULAŞMADI — SİPARİŞİ ELLE GİRİN #${no}*\n\nPOS siparişi kabul etmedi${why}; yeniden denemek aynı sonucu verir.\nLütfen siparişi POS'a elle girin; sistem yeniden denemeyecek.`
        : `*POS'A ULAŞMADI — SİPARİŞİ ELLE GİRİN #${no}*\n\nSipariş otomatik yeniden denemelere rağmen POS'a gönderilemedi${why}.\nLütfen siparişi POS'a elle girin; sistem artık yeniden denemeyecek.`,
      `#${no} POS'a ulasmadi, elle girin`,
    ).catch((error) => logger.warn({ error, tenantId, orderId }, 'POS gave-up staff notice failed'));
  }

  /**
   * The customer may cancel while a push is on its way (cancel is allowed
   * until externalOrderId is set): then the POS has an order the customer
   * cancelled — staff are told to cancel it in the POS.
   */
  private async warnIfCancelledAfterPush(tenantId: string, orderId: string): Promise<void> {
    const o = await prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { status: true, orderNumber: true } });
    if (o?.status !== 'CANCELLED') return;
    await notifyStaffPhones(
      tenantId,
      `*İPTAL EDİLEN SİPARİŞ POS'A DÜŞTÜ #${o.orderNumber || 0}*\n\nSipariş POS'a gönderilirken iptal edildi. Lütfen POS'tan da iptal edin; hazırlamayın.`,
      `#${o.orderNumber || 0} iptal, POS'tan silin`,
    ).catch((error) => logger.warn({ error, tenantId, orderId }, 'Cancelled-after-push staff notice failed'));
  }

  /** Staff-only SYSTEM note in the conversation (the panel inbox shows it). */
  private async posNote(tenantId: string, conversationId: string, text: string): Promise<void> {
    await prisma.message
      .create({ data: { tenantId, conversationId, direction: 'OUT', kind: 'SYSTEM', text: `${POS_NOTE_MARKER} ${text}` } })
      .catch((error) => logger.warn({ error, tenantId, conversationId }, 'POS SYSTEM note failed'));
  }

  /**
   * Handle order status update from POS webhook
   */
  async handleStatusUpdate(
    tenantId: string,
    externalOrderId: string,
    newStatus: string,
  ): Promise<{ orderId: string; conversationId: string; updatedStatus: string } | null> {
    // Find WhatRes order by externalOrderId (which is the POS orderId)
    // or by order.id (POS sends back our externalOrderId which is WhatRes order.id)
    let order = await prisma.order.findFirst({
      where: { id: externalOrderId, tenantId },
    });

    // If not found by id, try by externalOrderId
    if (!order) {
      order = await prisma.order.findFirst({
        where: { externalOrderId, tenantId },
      });
    }

    if (!order) {
      logger.warn({ tenantId, externalOrderId, newStatus }, 'POS webhook: Sipariş bulunamadı');
      return null;
    }

    // Map POS status → WhatRes status
    const statusMap: Record<string, string> = {
      PENDING: 'PENDING_CONFIRMATION',
      CONFIRMED: 'CONFIRMED',
      PREPARING: 'PREPARING',
      READY: 'READY',
      OUT_FOR_DELIVERY: 'DELIVERING',
      DELIVERED: 'DELIVERED',
      SERVED: 'DELIVERED',
      COMPLETED: 'DELIVERED',
      CANCELLED: 'CANCELLED',
    };

    const whatresStatus = statusMap[newStatus.toUpperCase()];
    if (!whatresStatus) {
      logger.warn({ tenantId, externalOrderId, newStatus }, 'Bilinmeyen POS status');
      return null;
    }

    // Don't update if already in same or later status
    const currentStatus = order.status;
    if (currentStatus === whatresStatus || currentStatus === 'DELIVERED' || currentStatus === 'CANCELLED') {
      logger.info(
        { tenantId, orderId: order.id, currentStatus, newStatus: whatresStatus },
        'Sipariş zaten bu durumda veya ilerlemede',
      );
      return null;
    }

    // Update order status
    await prisma.order.update({
      where: { id: order.id },
      data: { status: whatresStatus as any },
    });

    logger.info(
      { tenantId, orderId: order.id, from: currentStatus, to: whatresStatus },
      'POS webhook: Sipariş durumu güncellendi',
    );

    return {
      orderId: order.id,
      conversationId: order.conversationId,
      updatedStatus: whatresStatus,
    };
  }

  // ==================== HELPERS ====================

  /**
   * Generate Turkish synonym variations for a menu item name
   */
  private generateSynonyms(name: string): string[] {
    const synonyms: string[] = [];
    const lower = name.toLocaleLowerCase('tr');

    // Remove common suffixes for base form
    const variations = [
      lower,
      lower.replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ı/g, 'i'),
    ];

    // Only add variations that differ from the original
    for (const v of variations) {
      if (v !== name && v.length > 2) {
        synonyms.push(v);
      }
    }

    return synonyms;
  }
}

export const posIntegrationService = new PosIntegrationService();
