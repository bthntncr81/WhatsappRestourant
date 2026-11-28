import * as stringSimilarity from 'string-similarity';
import prisma from '../../db/prisma';
import { cacheService } from '../cache.service';
import { MenuCandidateDto, CanonicalMenuExport, CanonicalCategory } from '@whatres/shared';
import { createLogger } from '../../logger';
import { turkishNlpService } from './turkish-nlp.service';
import { embeddingService } from './embedding.service';
import { hasMultiPackCue, isMultiPackName } from './category-request';

const logger = createLogger();

// Configuration
const TOP_N_CANDIDATES = 10;
const MIN_SIMILARITY_SCORE = 0.15;
/** Score factor for a numbered multi-pack the customer did not ask for. */
const MULTI_PACK_PENALTY = 0.5;
/** Single products of a named category kept beyond the top N. */
const MAX_CATEGORY_EXTRA = 12;

/**
 * Interface for future embedding-based search
 */
export interface EmbeddingProvider {
  getEmbedding(text: string): Promise<number[]>;
  searchSimilar(
    tenantId: string,
    embedding: number[],
    topK: number
  ): Promise<{ itemId: string; score: number }[]>;
}

export class MenuCandidateService {
  // Optional embedding provider for future use
  private embeddingProvider: EmbeddingProvider | null = null;

  setEmbeddingProvider(provider: EmbeddingProvider): void {
    this.embeddingProvider = provider;
  }

  /**
   * Find top-N menu item candidates based on user text
   * Uses synonyms + fuzzy string matching
   */
  async findCandidates(
    tenantId: string,
    userText: string
  ): Promise<MenuCandidateDto[]> {
    const startTime = Date.now();

    // Get published menu
    const menu = await this.getPublishedMenu(tenantId);
    if (!menu) {
      logger.warn({ tenantId }, 'No published menu found for tenant');
      return [];
    }

    // Process user text with Turkish NLP (slang expansion + stemming)
    const nlpResult = turkishNlpService.processForMenuMatch(userText);
    const normalizedText = this.normalizeText(userText);
    const userWords = [...new Set([
      ...normalizedText.split(/\s+/).filter((w) => w.length > 1),
      ...nlpResult.stemmedWords.filter((w) => w.length > 1),
    ])];

    // All expanded text variants for full-text matching
    const expandedTexts = nlpResult.expandedTexts;

    // Check if user mentions a category name (e.g. "içecek", "tatlı", "burger")
    const matchedCategoryNames = new Set<string>();
    for (const category of menu.categories) {
      const normalizedCategory = this.normalizeText(category.name);
      // Check singular/plural/stem forms of category
      const categoryStems = this.getCategoryStems(normalizedCategory);
      for (const stem of categoryStems) {
        if (stem.length >= 3 && userWords.some((uw) => uw === stem || uw.includes(stem) || stem.includes(uw))) {
          matchedCategoryNames.add(category.name);
        }
      }
    }

    // Score each menu item
    const candidates: MenuCandidateDto[] = [];

    for (const category of menu.categories) {
      for (const item of category.items) {
        if (!item.isActive) continue;

        const score = this.scoreItem(
          item,
          menu.synonyms,
          normalizedText,
          userWords,
          expandedTexts
        );

        // Boost score if item belongs to a matched category
        if (matchedCategoryNames.has(category.name)) {
          score.totalScore = Math.max(score.totalScore, 0.3);
        }

        if (score.totalScore >= MIN_SIMILARITY_SCORE) {
          candidates.push({
            menuItemId: item.id,
            name: item.name,
            category: category.name,
            basePrice: item.basePrice,
            effectivePrice: item.effectivePrice ?? item.basePrice,
            synonymsMatched: score.matchedSynonyms,
            score: score.totalScore,
            description: item.description,
          });
        }
      }
    }

    // Embedding-based boost: if embedding service is available, use it as extra signal
    if (embeddingService.isAvailable()) {
      try {
        const queryEmbedding = await embeddingService.getEmbedding(userText);
        const embeddingResults = await embeddingService.searchSimilar(
          tenantId,
          queryEmbedding,
          TOP_N_CANDIDATES
        );

        // Boost existing candidates or add new ones from embedding search
        const embeddingMap = new Map(
          embeddingResults.map((r) => [r.itemId, r.score])
        );

        for (const candidate of candidates) {
          const embScore = embeddingMap.get(candidate.menuItemId);
          if (embScore && embScore > 0.3) {
            // Blend: add up to 0.3 bonus from embedding similarity
            candidate.score = Math.min(1, candidate.score + embScore * 0.3);
          }
        }

        // Add items found by embeddings but missed by text search
        for (const embResult of embeddingResults) {
          if (
            embResult.score > 0.5 &&
            !candidates.some((c) => c.menuItemId === embResult.itemId)
          ) {
            // Look up item details from menu
            for (const category of menu.categories) {
              const item = category.items.find(
                (i) => i.id === embResult.itemId && i.isActive
              );
              if (item) {
                candidates.push({
                  menuItemId: item.id,
                  name: item.name,
                  category: category.name,
                  basePrice: item.basePrice,
                  effectivePrice: item.effectivePrice ?? item.basePrice,
                  synonymsMatched: [],
                  score: embResult.score * 0.4,
                  description: item.description,
                });
                break;
              }
            }
          }
        }
      } catch (error) {
        // Embedding search is optional, don't fail if it errors
        logger.warn({ error, tenantId }, 'Embedding search failed, using text-only');
      }
    }

    // Numbered multi-packs ("2'li Efsane Pizza") only lead when the customer
    // asked for one. Their names (and weight-2 synonyms) carry the category
    // word "Pizza" that the single pizzas lack, so "anadolu pizza" ranked 36
    // bundles above "Anadolu" (High Five 13.11).
    if (!hasMultiPackCue(userText)) {
      for (const c of candidates) {
        if (isMultiPackName(c.name)) c.score *= MULTI_PACK_PENALTY;
      }
    }

    // Sort by score and take top N. A product whose WHOLE name is in the text
    // ("3'lü Gurme Pizza + İçecek") leads, longest name first: with many
    // bundles at score 1.0 the menu order decided, the Gurme packs fell out of
    // the top N and the 2'li Efsane was started (28.11 copy-env run).
    const fullName = new Map(candidates.map((c) => [c.menuItemId, this.nameFullyInText(c.name, userText)]));
    candidates.sort((a, b) => {
      const fa = fullName.get(a.menuItemId) ?? 0;
      const fb = fullName.get(b.menuItemId) ?? 0;
      if ((fa > 0) !== (fb > 0)) return fb - fa;
      if (fa > 0 && fa !== fb) return fb - fa;
      return b.score - a.score;
    });
    const topCandidates = candidates.slice(0, TOP_N_CANDIDATES);

    // The single products of a category the customer named stay visible to the
    // extractor even when other matches fill the top N — otherwise it answers
    // "there is no single pizza" from a list of bundles only.
    if (matchedCategoryNames.size > 0) {
      const extra = candidates
        .slice(TOP_N_CANDIDATES)
        .filter((c) => matchedCategoryNames.has(c.category) && !isMultiPackName(c.name))
        .slice(0, MAX_CATEGORY_EXTRA);
      topCandidates.push(...extra);
    }

    logger.info(
      {
        tenantId,
        userText: userText.substring(0, 50),
        candidatesFound: topCandidates.length,
        durationMs: Date.now() - startTime,
      },
      'Menu candidates search completed'
    );

    return topCandidates;
  }

  /**
   * Score a menu item against user text
   */
  private scoreItem(
    item: { id: string; name: string; description: string | null },
    synonyms: Array<{
      phrase: string;
      mapsTo: { type: 'item' | 'option'; id: string; name: string };
      weight: number;
    }>,
    normalizedText: string,
    userWords: string[],
    expandedTexts: string[] = []
  ): { totalScore: number; matchedSynonyms: string[] } {
    let totalScore = 0;
    const matchedSynonyms: string[] = [];

    const normalizedName = this.normalizeText(item.name);
    const nameWords = normalizedName.split(/\s+/).filter((w) => w.length > 1);
    // Get stemmed variants of menu item name words for stem-level matching
    const nameStemmedWords = nameWords.map((w) => turkishNlpService.stem(w));

    // 1. Exact containment check (highest priority)
    // Check against all expanded texts (slang expansions)
    const allTexts = [normalizedText, ...expandedTexts];
    let bestContainmentScore = 0;

    for (const text of allTexts) {
      if (text.includes(normalizedName)) {
        bestContainmentScore = Math.max(bestContainmentScore, 0.8);
        break;
      }
    }

    if (bestContainmentScore > 0) {
      totalScore += bestContainmentScore;
    } else {
      // Check if any significant name word appears exactly in user text (including stemmed)
      const exactWordMatches = nameWords.filter((nw) =>
        nw.length >= 3 && userWords.some((uw) => uw === nw)
      );
      // Also check stem-level matches
      const stemMatches = nameStemmedWords.filter((nw) =>
        nw.length >= 3 && userWords.some((uw) =>
          uw !== nw && turkishNlpService.stem(uw) === nw
        )
      );

      const totalWordMatches = new Set([
        ...exactWordMatches,
        ...stemMatches,
      ]).size;

      if (totalWordMatches > 0) {
        totalScore += 0.5 * (totalWordMatches / nameWords.length);
      }

      // Fuzzy word matching for close matches (e.g. typos)
      const fuzzyWordMatches = nameWords.filter((nw) =>
        nw.length >= 3 && userWords.some(
          (uw) => uw !== nw && stringSimilarity.compareTwoStrings(uw, nw) > 0.7
        )
      );
      if (fuzzyWordMatches.length > 0) {
        totalScore += 0.3 * (fuzzyWordMatches.length / nameWords.length);
      }
    }

    // 2. Full-text similarity (check against all expanded texts too)
    let bestNameSimilarity = stringSimilarity.compareTwoStrings(
      normalizedText,
      normalizedName
    );
    for (const text of expandedTexts) {
      const sim = stringSimilarity.compareTwoStrings(text, normalizedName);
      bestNameSimilarity = Math.max(bestNameSimilarity, sim);
    }
    totalScore += bestNameSimilarity * 0.2;

    // 3. Synonym matching
    const itemSynonyms = synonyms.filter(
      (s) => s.mapsTo.type === 'item' && s.mapsTo.id === item.id
    );

    for (const synonym of itemSynonyms) {
      const normalizedPhrase = this.normalizeText(synonym.phrase);

      // Check if phrase appears in any expanded text variant
      let synonymMatched = false;
      for (const text of allTexts) {
        if (text.includes(normalizedPhrase)) {
          totalScore += 0.5 * synonym.weight;
          matchedSynonyms.push(synonym.phrase);
          synonymMatched = true;
          break;
        }
      }

      if (!synonymMatched) {
        // Check individual synonym words (including stem + fuzzy matching)
        const synWords = normalizedPhrase.split(/\s+/).filter((w) => w.length >= 3);
        const synExactMatches = synWords.filter((sw) => userWords.some((uw) => uw === sw));
        const synStemMatches = synWords.filter((sw) =>
          userWords.some((uw) => uw !== sw && turkishNlpService.stem(uw) === turkishNlpService.stem(sw))
        );
        // Fuzzy word matching for typos/suffix variations (e.g. "batuninki" ≈ "batununki")
        const synFuzzyMatches = synWords.filter((sw) =>
          sw.length >= 3 && userWords.some(
            (uw) => uw !== sw && stringSimilarity.compareTwoStrings(uw, sw) > 0.7
          )
        );
        const totalSynMatches = new Set([...synExactMatches, ...synStemMatches, ...synFuzzyMatches]).size;

        if (totalSynMatches > 0) {
          totalScore += 0.4 * synonym.weight * (totalSynMatches / synWords.length);
          matchedSynonyms.push(synonym.phrase);
        } else {
          // Full-text similarity against all expanded texts
          let bestPhraseSim = stringSimilarity.compareTwoStrings(
            normalizedText,
            normalizedPhrase
          );
          for (const text of expandedTexts) {
            bestPhraseSim = Math.max(
              bestPhraseSim,
              stringSimilarity.compareTwoStrings(text, normalizedPhrase)
            );
          }
          if (bestPhraseSim > 0.5) {
            totalScore += bestPhraseSim * 0.3 * synonym.weight;
            matchedSynonyms.push(synonym.phrase);
          }
        }
      }
    }

    // 4. Description match (lowest priority)
    if (item.description) {
      const normalizedDesc = this.normalizeText(item.description);
      const descWords = normalizedDesc.split(/\s+/).filter((w) => w.length >= 3).slice(0, 10);
      const descMatches = descWords.filter((dw) =>
        userWords.some((uw) => uw === dw || stringSimilarity.compareTwoStrings(uw, dw) > 0.7)
      );
      if (descMatches.length > 0) {
        totalScore += (descMatches.length / descWords.length) * 0.1;
      }
    }

    // Normalize score to 0-1 range
    totalScore = Math.min(1, totalScore);

    return { totalScore, matchedSynonyms };
  }

  /**
   * Get stem variations for category matching (Turkish plural/suffix removal)
   * e.g. "icecekler" → ["icecekler", "icecek"], "tatlilar" → ["tatlilar", "tatli"]
   */
  private getCategoryStems(normalizedCategory: string): string[] {
    const stems = new Set([normalizedCategory]);
    // Use Turkish NLP stemmer for better suffix removal
    stems.add(turkishNlpService.stem(normalizedCategory));
    // Also add basic plural removal as fallback
    if (normalizedCategory.endsWith('ler') || normalizedCategory.endsWith('lar')) {
      stems.add(normalizedCategory.slice(0, -3));
    }
    if (normalizedCategory.endsWith('leri') || normalizedCategory.endsWith('lari')) {
      stems.add(normalizedCategory.slice(0, -4));
    }
    return Array.from(stems);
  }

  /**
   * Normalize text for comparison
   */
  /**
   * Number of name words when every word of the item name is in the text
   * (a Turkish suffix on the text word is fine: "icecekli" → "icecek";
   * "3'lü" / "3lü" / "3 lü" are the same), else 0.
   */
  nameFullyInText(name: string, text: string): number {
    const glue = (t: string) => this.normalizeText(t).replace(/\b(\d) (li|lu)\b/g, '$1$2');
    const nw = glue(name).split(' ').filter(Boolean);
    if (nw.length === 0) return 0;
    // The text as written plus its English → Turkish expansions ("4 gourmet
    // pizzas with drinks and dessert" → "4 gurme pizzas icecek tatli").
    const variants = [text, ...turkishNlpService.expandSlang(text)];
    // "tam sandviçten iki tane içecekli menü" names "2'li Tam Sandviç + İçecek"
    // (TR-128): a Turkish number word counts for "N'li" only next to a pack word.
    if (/\b(menu\w*|paket\w*|kampanya\w*|deal|combo|set)\b/.test(this.normalizeText(text))) {
      const nums: Record<string, string> = { iki: '2', uc: '3', dort: '4', bes: '5' };
      const t2 = this.normalizeText(text).replace(/\b(iki|uc|dort|bes)\b/g, (w) => nums[w]);
      if (t2 !== this.normalizeText(text)) variants.push(t2);
    }
    for (const v of variants) {
      const tw = glue(v).split(' ').filter(Boolean);
      const ok = nw.every((w) =>
        tw.some(
          (t) =>
            t === w ||
            (w.length >= 4 && t.startsWith(w) && t.length - w.length <= 3) ||
            // "4" (or "4x") for "4lu" / "2li"
            (/^\d(li|lu)$/.test(w) && (t === w[0] || t === `${w[0]}x`)),
        ),
      );
      if (ok) return nw.length;
    }
    return 0;
  }

  private normalizeText(text: string): string {
    return text
      .toLowerCase()
      .replace(/ı/g, 'i')   // Turkish dotless ı → i (before NFD, since ı doesn't decompose)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Remove diacritics
      .replace(/[^a-z0-9\s]/g, ' ') // Remove special chars
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Get published menu (from cache or DB)
   */
  /**
   * Active numbered multi-packs of the published menu whose full name appears
   * in `text` (our own recent messages: "3'lü Eko Pizza + Tatlı 1449.00 TL").
   * Used for the "pending pack" of a price question (orchestrator).
   */
  async findMultiPacksNamedIn(tenantId: string, text: string): Promise<MenuCandidateDto[]> {
    const menu = await this.getPublishedMenu(tenantId);
    if (!menu || !text) return [];
    const said = this.normalizeText(text);
    const out: MenuCandidateDto[] = [];
    for (const category of menu.categories) {
      for (const item of category.items) {
        if (!item.isActive || !isMultiPackName(item.name)) continue;
        const n = this.normalizeText(item.name);
        if (!n || !` ${said} `.includes(` ${n} `)) continue;
        out.push({
          menuItemId: item.id,
          name: item.name,
          category: category.name,
          basePrice: item.basePrice,
          effectivePrice: item.effectivePrice ?? item.basePrice,
          synonymsMatched: [],
          score: 0.2,
          description: item.description,
        });
      }
    }
    return out;
  }

  private async getPublishedMenu(
    tenantId: string
  ): Promise<CanonicalMenuExport | null> {
    // Try cache first
    const cached = await cacheService.getPublishedMenu(tenantId);
    if (cached) {
      return cached;
    }

    // Fallback to building from DB - check active version first
    const tenantConfig = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { activeMenuVersionId: true },
    });

    let latestPublished = null;
    if (tenantConfig?.activeMenuVersionId) {
      latestPublished = await prisma.menuVersion.findFirst({
        where: { id: tenantConfig.activeMenuVersionId, tenantId, publishedAt: { not: null } },
      });
    }
    if (!latestPublished) {
      latestPublished = await prisma.menuVersion.findFirst({
        where: { tenantId, publishedAt: { not: null } },
        orderBy: { publishedAt: 'desc' },
      });
    }

    if (!latestPublished) {
      return null;
    }

    // Build menu export (simplified version)
    const items = await prisma.menuItem.findMany({
      where: { tenantId, versionId: latestPublished.id },
      include: {
        optionGroups: {
          include: {
            group: {
              include: { options: true },
            },
          },
        },
      },
    });

    const synonyms = await prisma.menuSynonym.findMany({
      where: { tenantId, versionId: latestPublished.id },
      include: { item: true, option: true },
    });

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
    });

    if (!tenant) return null;

    // Group items by category
    const categoryMap = new Map<string, CanonicalCategory>();

    for (const item of items) {
      if (!categoryMap.has(item.category)) {
        categoryMap.set(item.category, { name: item.category, items: [] });
      }
      const bp = Number(item.basePrice);
      categoryMap.get(item.category)!.items.push({
        id: item.id,
        name: item.name,
        description: item.description,
        basePrice: bp,
        effectivePrice: bp,
        isActive: item.isActive,
        isReadyFood: item.isReadyFood,
        optionGroupIds: item.optionGroups.map((og) => og.groupId),
      });
    }

    const menu: CanonicalMenuExport = {
      version: latestPublished.version,
      exportedAt: new Date().toISOString(),
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
      },
      categories: Array.from(categoryMap.values()),
      optionGroups: [],
      synonyms: synonyms
        .filter((s) => s.item || s.option)
        .map((s) => ({
          phrase: s.phrase,
          mapsTo: {
            type: s.mapsToItemId ? ('item' as const) : ('option' as const),
            id: (s.mapsToItemId || s.mapsToOptionId)!,
            name: (s.item?.name || s.option?.name)!,
          },
          weight: s.weight,
        })),
    };

    // Cache for future use
    await cacheService.setPublishedMenu(tenantId, menu);

    // Build embedding index in background if available
    embeddingService.buildIndex(tenantId, menu).catch(() => {});

    return menu;
  }

  /**
   * Get option groups for candidate items
   */
  async getOptionGroupsForItems(
    tenantId: string,
    menuItemIds: string[]
  ): Promise<
    Map<
      string,
      Array<{
        id: string;
        name: string;
        type: 'SINGLE' | 'MULTI';
        required: boolean;
        options: Array<{
          id: string;
          name: string;
          priceDelta: number;
          isDefault: boolean;
        }>;
      }>
    >
  > {
    const result = new Map();

    // Get all items with their option groups
    const items = await prisma.menuItem.findMany({
      where: { id: { in: menuItemIds }, tenantId },
      include: {
        optionGroups: {
          include: {
            group: {
              include: {
                options: {
                  where: { isActive: true },
                  orderBy: { sortOrder: 'asc' },
                },
              },
            },
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    });

    for (const item of items) {
      const groups = item.optionGroups.map((og) => ({
        id: og.group.id,
        name: og.group.name,
        type: og.group.type as 'SINGLE' | 'MULTI',
        required: og.group.required,
        minSelect: og.group.minSelect,
        maxSelect: og.group.maxSelect,
        options: og.group.options.map((opt) => ({
          id: opt.id,
          name: opt.name,
          priceDelta: Number(opt.priceDelta),
          isDefault: opt.isDefault,
        })),
      }));
      result.set(item.id, groups);
    }

    return result;
  }
}

export const menuCandidateService = new MenuCandidateService();


