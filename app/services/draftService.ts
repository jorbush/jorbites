import crypto from 'crypto';
import { redis } from '@/app/lib/redis';
import { releaseAllLocks } from '@/app/lib/redisLock';
import { logger } from '@/app/lib/axiom/server';
import { SafeUser } from '@/app/types';
import {
    SharedDraft,
    SingleDraft,
    DraftSummary,
    CoCookRole,
} from '@/app/types/draft';
import {
    DRAFT_TTL_SECONDS,
    USER_DRAFTS_TTL_SECONDS,
    MAX_CO_COOKS,
    MAX_LINKED_RECIPES,
    MAX_SOLO_DRAFT_SLOTS,
    SOLO_DRAFT_TTL_SECONDS,
} from '@/app/utils/constants';

interface RedisClient {
    get(key: string): Promise<string | null>;
    set(
        key: string,
        value: string,
        mode?: string,
        duration?: number
    ): Promise<string | null>;
    del(...keys: string[]): Promise<number>;
    sadd(key: string, ...members: string[]): Promise<number>;
    srem(key: string, ...members: string[]): Promise<number>;
    smembers(key: string): Promise<string[]>;
    expire(key: string, seconds: number): Promise<number>;
    eval(
        script: string,
        numKeys: number,
        ...args: (string | number)[]
    ): Promise<unknown>;
}

const redisClient = redis as unknown as RedisClient;

const SAVE_SOLO_DRAFT_SCRIPT = `
local soloIds = redis.call('SMEMBERS', KEYS[2])
for _, id in ipairs(soloIds) do
    if redis.call('EXISTS', ARGV[6] .. id) == 0 then
        redis.call('SREM', KEYS[2], id)
    end
end

local draftExists = redis.call('EXISTS', KEYS[1])
if draftExists == 0 and redis.call('SCARD', KEYS[2]) >= tonumber(ARGV[4]) then
    if redis.call('SCARD', KEYS[2]) > 0 then
        redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
    end
    return 0
end

redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
redis.call('SADD', KEYS[2], ARGV[1])
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
redis.call('SADD', KEYS[3], ARGV[1])
redis.call('EXPIRE', KEYS[3], tonumber(ARGV[5]))
return 1
`;

const JOIN_SHARED_DRAFT_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
    return cjson.encode({ ok = 0, error = 'draft_not_found' })
end

local decoded, draft = pcall(cjson.decode, raw)
if not decoded or type(draft) ~= 'table' then
    return cjson.encode({ ok = 0, error = 'invalid_draft_data' })
end

if draft.inviteToken ~= ARGV[1] then
    return cjson.encode({ ok = 0, error = 'invalid_invite_token' })
end

local userId = ARGV[2]
local maxCoCooks = tonumber(ARGV[3])
local coCooks = draft.coCooksIds or {}

local isOwner = (draft.ownerId == userId)
local alreadyMember = false

for _, id in ipairs(coCooks) do
    if id == userId then
        alreadyMember = true
        break
    end
end

if not isOwner and not alreadyMember then
    if #coCooks >= maxCoCooks then
        return cjson.encode({ ok = 0, error = 'co_cook_limit_reached' })
    end
    table.insert(coCooks, userId)
    draft.coCooksIds = coCooks
end

draft.updatedAt = ARGV[5]
local updatedRaw = cjson.encode(draft)
redis.call('SET', KEYS[1], updatedRaw, 'EX', tonumber(ARGV[4]))
redis.call('SADD', KEYS[2], draft.draftId or ARGV[7])
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[6]))

return cjson.encode({ ok = 1, draft = draft })
`;

const ALLOWED_DRAFT_FIELDS: (keyof SharedDraft)[] = [
    'currentStep',
    'title',
    'description',
    'categories',
    'mealTypes',
    'method',
    'imageSrc',
    'imageSrc1',
    'imageSrc2',
    'imageSrc3',
    'ingredients',
    'steps',
    'minutes',
    'prepTime',
    'cookTime',
    'coCooksIds',
    'coCookRoles',
    'lastModifiedBy',
    'linkedRecipeIds',
    'youtubeUrl',
    'questId',
    'forkedFromRecipeId',
    'forkedFromTitle',
    'forkedFromIngredients',
    'forkedFromSteps',
];

const STRING_FIELDS = new Set([
    'title',
    'description',
    'method',
    'imageSrc',
    'imageSrc1',
    'imageSrc2',
    'imageSrc3',
    'youtubeUrl',
    'questId',
    'forkedFromRecipeId',
    'forkedFromTitle',
]);

const ARRAY_FIELDS = new Set([
    'categories',
    'mealTypes',
    'ingredients',
    'steps',
    'coCooksIds',
    'linkedRecipeIds',
    'forkedFromIngredients',
    'forkedFromSteps',
]);

const NUMBER_OR_NULL_FIELDS = new Set([
    'currentStep',
    'minutes',
    'prepTime',
    'cookTime',
]);

/**
 * Filter an arbitrary payload to only allowed draft fields and validate runtime types
 * to prevent field and prototype pollution (C3).
 */
function sanitizeDraftPayload(body: unknown): Partial<SharedDraft> {
    const sanitized: Partial<SharedDraft> = {};
    if (!body || typeof body !== 'object' || Array.isArray(body))
        return sanitized;
    const rec = body as Record<string, unknown>;

    for (const field of ALLOWED_DRAFT_FIELDS) {
        const val = rec[field];
        if (val === undefined) continue;

        if (STRING_FIELDS.has(field)) {
            if (val === null) {
                (sanitized as Record<string, unknown>)[field] = null;
            } else if (typeof val === 'string') {
                (sanitized as Record<string, unknown>)[field] = val;
            }
        } else if (ARRAY_FIELDS.has(field)) {
            if (Array.isArray(val)) {
                (sanitized as Record<string, unknown>)[field] = val.filter(
                    (item): item is string => typeof item === 'string'
                );
            }
        } else if (NUMBER_OR_NULL_FIELDS.has(field)) {
            if (val === null) {
                (sanitized as Record<string, unknown>)[field] = null;
            } else if (typeof val === 'number' && !Number.isNaN(val)) {
                (sanitized as Record<string, unknown>)[field] = val;
            } else if (
                typeof val === 'string' &&
                val.trim() !== '' &&
                !Number.isNaN(Number(val))
            ) {
                (sanitized as Record<string, unknown>)[field] = Number(val);
            }
        } else if (field === 'coCookRoles') {
            if (
                typeof val === 'object' &&
                val !== null &&
                !Array.isArray(val)
            ) {
                const roles: Record<string, CoCookRole> = {};
                for (const [k, v] of Object.entries(val)) {
                    if (v === 'editor' || v === 'viewer') {
                        roles[k] = v;
                    }
                }
                sanitized.coCookRoles = roles;
            }
        } else if (field === 'lastModifiedBy') {
            if (
                typeof val === 'object' &&
                val !== null &&
                !Array.isArray(val)
            ) {
                const obj = val as Record<string, unknown>;
                if (typeof obj.id === 'string') {
                    sanitized.lastModifiedBy = {
                        id: obj.id,
                        name:
                            typeof obj.name === 'string' ? obj.name : undefined,
                    };
                }
            }
        }
    }
    return sanitized;
}

export class DraftService {
    /**
     * Atomically adds a draft ID to a user's active drafts set (A1).
     */
    static async addToUserDrafts(
        userId: string,
        draftId: string
    ): Promise<void> {
        const key = `user:drafts:${userId}`;
        try {
            if (typeof redisClient.sadd === 'function') {
                await redisClient.sadd(key, draftId);
                if (typeof redisClient.expire === 'function') {
                    await redisClient.expire(key, USER_DRAFTS_TTL_SECONDS);
                }
            }
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.addToUserDrafts error', {
                error: message,
                userId,
                draftId,
            });
        }
    }

    /**
     * Atomically removes a draft ID from a user's active drafts set (A1, M2).
     */
    static async removeFromUserDrafts(
        userId: string,
        draftId: string
    ): Promise<void> {
        const key = `user:drafts:${userId}`;
        try {
            if (typeof redisClient.srem === 'function') {
                await redisClient.srem(key, draftId);
            }
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.removeFromUserDrafts error', {
                error: message,
                userId,
                draftId,
            });
        }
    }

    /**
     * Retrieves the list of active draft IDs for a user (A1).
     */
    static async getUserDraftIds(userId: string): Promise<string[]> {
        const key = `user:drafts:${userId}`;
        try {
            if (typeof redisClient.smembers === 'function') {
                const members = await redisClient.smembers(key);
                if (Array.isArray(members)) {
                    return members;
                }
            }
            return [];
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.getUserDraftIds error', {
                error: message,
                userId,
            });
            return [];
        }
    }

    static async getSoloDraftIds(userId: string): Promise<string[]> {
        const key = `user:solo-drafts:${userId}`;
        try {
            if (typeof redisClient.smembers === 'function') {
                const members = await redisClient.smembers(key);
                if (Array.isArray(members)) return members;
            }
            return [];
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.getSoloDraftIds error', {
                error: message,
                userId,
            });
            return [];
        }
    }

    static async removeFromSoloDrafts(
        userId: string,
        draftId: string
    ): Promise<void> {
        const key = `user:solo-drafts:${userId}`;
        try {
            if (typeof redisClient.srem === 'function') {
                await redisClient.srem(key, draftId);
            }
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.removeFromSoloDrafts error', {
                error: message,
                userId,
                draftId,
            });
        }
    }

    private static normalizeForkBaselineArrays(
        draft: Pick<
            SharedDraft | SingleDraft,
            'forkedFromIngredients' | 'forkedFromSteps'
        >
    ): Pick<
        SharedDraft | SingleDraft,
        'forkedFromIngredients' | 'forkedFromSteps'
    > {
        return {
            ...(draft.forkedFromIngredients !== undefined
                ? {
                      forkedFromIngredients: Array.isArray(
                          draft.forkedFromIngredients
                      )
                          ? draft.forkedFromIngredients
                          : [],
                  }
                : {}),
            ...(draft.forkedFromSteps !== undefined
                ? {
                      forkedFromSteps: Array.isArray(draft.forkedFromSteps)
                          ? draft.forkedFromSteps
                          : [],
                  }
                : {}),
        };
    }

    /**
     * Normalizes shared draft array properties to ensure they are always valid arrays,
     * protecting against Redis Lua cjson empty-table `{}` conversions.
     */
    static normalizeSharedDraft(draft: SharedDraft): SharedDraft {
        if (!draft || typeof draft !== 'object') return draft;
        return {
            ...draft,
            type: 'shared',
            categories: Array.isArray(draft.categories) ? draft.categories : [],
            mealTypes: Array.isArray(draft.mealTypes) ? draft.mealTypes : [],
            ingredients: Array.isArray(draft.ingredients)
                ? draft.ingredients
                : [],
            steps: Array.isArray(draft.steps) ? draft.steps : [],
            coCooksIds: Array.isArray(draft.coCooksIds) ? draft.coCooksIds : [],
            coCookRoles:
                draft.coCookRoles && typeof draft.coCookRoles === 'object'
                    ? draft.coCookRoles
                    : {},
            linkedRecipeIds: Array.isArray(draft.linkedRecipeIds)
                ? draft.linkedRecipeIds
                : [],
            ...this.normalizeForkBaselineArrays(draft),
        };
    }

    /**
     * Normalizes single-user draft array properties to ensure they are always valid arrays.
     */
    static normalizeSingleDraft(draft: SingleDraft): SingleDraft {
        if (!draft || typeof draft !== 'object') return draft;
        return {
            ...draft,
            type: 'solo',
            categories: Array.isArray(draft.categories) ? draft.categories : [],
            mealTypes: Array.isArray(draft.mealTypes) ? draft.mealTypes : [],
            ingredients: Array.isArray(draft.ingredients)
                ? draft.ingredients
                : [],
            steps: Array.isArray(draft.steps) ? draft.steps : [],
            coCooksIds: Array.isArray(draft.coCooksIds) ? draft.coCooksIds : [],
            linkedRecipeIds: Array.isArray(draft.linkedRecipeIds)
                ? draft.linkedRecipeIds
                : [],
            ...this.normalizeForkBaselineArrays(draft),
        };
    }

    /**
     * Masks sensitive fields like inviteToken for non-owner participants (B4).
     */
    static maskSharedDraft(draft: SharedDraft): SharedDraft {
        const { inviteToken: _inviteToken, ...sanitized } = draft;
        return sanitized as SharedDraft;
    }

    /**
     * Retrieves a shared draft by ID.
     * Sanitizes inviteToken if requester is not the draft owner (B4).
     */
    static async getSharedDraft(
        draftId: string,
        requesterUserId?: string
    ): Promise<SharedDraft | null> {
        const key = `draft:shared:${draftId}`;
        try {
            const raw = await redis.get(key);
            if (!raw) return null;

            let draft: SharedDraft;
            try {
                draft = JSON.parse(raw);
            } catch {
                return null;
            }

            draft = this.normalizeSharedDraft(draft);

            // Authorization check if requester is provided
            if (requesterUserId) {
                const isOwner = draft.ownerId === requesterUserId;
                const isCoCook =
                    Array.isArray(draft.coCooksIds) &&
                    draft.coCooksIds.includes(requesterUserId);

                if (!isOwner && !isCoCook) {
                    return null;
                }

                // Mask inviteToken for non-owners (B4)
                if (!isOwner) {
                    return this.maskSharedDraft(draft);
                }
            }

            return draft;
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.getSharedDraft error', {
                error: message,
                draftId,
            });
            return null;
        }
    }

    /**
     * Saves or merges a shared draft (B2, C3, H1).
     * Enforces MAX_CO_COOKS and MAX_LINKED_RECIPES (B3).
     */
    static async saveSharedDraft(
        draftId: string,
        payload: Partial<SharedDraft>,
        currentUser: SafeUser
    ): Promise<SharedDraft> {
        const key = `draft:shared:${draftId}`;
        const rawExisting = await this.getSharedDraft(draftId);
        const existing = rawExisting
            ? this.normalizeSharedDraft(rawExisting)
            : null;

        if (
            existing &&
            existing.ownerId &&
            existing.ownerId !== currentUser.id
        ) {
            const isCoCook =
                Array.isArray(existing.coCooksIds) &&
                existing.coCooksIds.includes(currentUser.id);
            if (!isCoCook) {
                throw new Error('UNAUTHORIZED_DRAFT_UPDATE');
            }
            const userRole = existing.coCookRoles?.[currentUser.id] || 'editor';
            if (userRole === 'viewer') {
                throw new Error('VIEWER_CANNOT_EDIT');
            }
        }

        const sanitizedPayload = sanitizeDraftPayload(payload);

        let finalCoCooks: string[];
        if (existing && currentUser.id !== existing.ownerId) {
            // Non-owners (co-cooks) can never modify or wipe the co-cooks roster
            finalCoCooks = Array.isArray(existing.coCooksIds)
                ? existing.coCooksIds
                : [];
        } else if (sanitizedPayload.coCooksIds !== undefined) {
            const incomingCoCooks = Array.isArray(sanitizedPayload.coCooksIds)
                ? sanitizedPayload.coCooksIds
                : [];
            // Owner update: if coCooksIds is empty array but existing draft has co-cooks,
            // only wipe if explicitly on the RELATED_CONTENT step; otherwise preserve.
            if (
                incomingCoCooks.length === 0 &&
                (existing?.coCooksIds?.length || 0) > 0 &&
                sanitizedPayload.currentStep !== 5 // STEPS.RELATED_CONTENT
            ) {
                finalCoCooks = Array.isArray(existing?.coCooksIds)
                    ? existing.coCooksIds
                    : [];
            } else {
                finalCoCooks = incomingCoCooks;
            }
        } else {
            finalCoCooks = Array.isArray(existing?.coCooksIds)
                ? existing.coCooksIds
                : [];
        }
        const limitedCoCooks = Array.from(new Set(finalCoCooks)).slice(
            0,
            MAX_CO_COOKS
        );

        const rawLinked =
            sanitizedPayload.linkedRecipeIds !== undefined
                ? sanitizedPayload.linkedRecipeIds
                : existing?.linkedRecipeIds || [];
        const safeRawLinked = Array.isArray(rawLinked) ? rawLinked : [];
        const limitedLinked = Array.from(new Set(safeRawLinked)).slice(
            0,
            MAX_LINKED_RECIPES
        );

        const merged: SharedDraft = {
            ...existing,
            ...sanitizedPayload,
            draftId,
            currentStep:
                sanitizedPayload.currentStep !== undefined
                    ? sanitizedPayload.currentStep
                    : existing?.currentStep !== undefined
                      ? existing.currentStep
                      : 0,
            ownerId: existing?.ownerId || currentUser.id,
            ownerName: existing?.ownerName || currentUser.name || 'Chef',
            ingredients:
                sanitizedPayload.ingredients !== undefined &&
                Array.isArray(sanitizedPayload.ingredients)
                    ? sanitizedPayload.ingredients
                    : Array.isArray(existing?.ingredients)
                      ? existing.ingredients
                      : [],
            steps:
                sanitizedPayload.steps !== undefined &&
                Array.isArray(sanitizedPayload.steps)
                    ? sanitizedPayload.steps
                    : Array.isArray(existing?.steps)
                      ? existing.steps
                      : [],
            categories:
                sanitizedPayload.categories !== undefined &&
                Array.isArray(sanitizedPayload.categories)
                    ? sanitizedPayload.categories
                    : Array.isArray(existing?.categories)
                      ? existing.categories
                      : [],
            mealTypes:
                sanitizedPayload.mealTypes !== undefined &&
                Array.isArray(sanitizedPayload.mealTypes)
                    ? sanitizedPayload.mealTypes
                    : Array.isArray(existing?.mealTypes)
                      ? existing.mealTypes
                      : [],
            title:
                sanitizedPayload.title !== undefined
                    ? sanitizedPayload.title
                    : existing?.title || '',
            description:
                sanitizedPayload.description !== undefined
                    ? sanitizedPayload.description
                    : existing?.description || '',
            method:
                sanitizedPayload.method !== undefined
                    ? sanitizedPayload.method
                    : existing?.method || '',
            imageSrc:
                sanitizedPayload.imageSrc !== undefined
                    ? sanitizedPayload.imageSrc
                    : existing?.imageSrc || '',
            imageSrc1:
                sanitizedPayload.imageSrc1 !== undefined
                    ? sanitizedPayload.imageSrc1
                    : existing?.imageSrc1 || '',
            imageSrc2:
                sanitizedPayload.imageSrc2 !== undefined
                    ? sanitizedPayload.imageSrc2
                    : existing?.imageSrc2 || '',
            imageSrc3:
                sanitizedPayload.imageSrc3 !== undefined
                    ? sanitizedPayload.imageSrc3
                    : existing?.imageSrc3 || '',
            minutes:
                sanitizedPayload.minutes !== undefined
                    ? sanitizedPayload.minutes
                    : existing?.minutes !== undefined
                      ? existing.minutes
                      : 30,
            prepTime:
                sanitizedPayload.prepTime !== undefined
                    ? sanitizedPayload.prepTime
                    : existing?.prepTime,
            cookTime:
                sanitizedPayload.cookTime !== undefined
                    ? sanitizedPayload.cookTime
                    : existing?.cookTime,
            coCooksIds: limitedCoCooks,
            coCookRoles:
                currentUser.id === (existing?.ownerId || currentUser.id) &&
                sanitizedPayload.coCookRoles
                    ? {
                          ...existing?.coCookRoles,
                          ...sanitizedPayload.coCookRoles,
                      }
                    : existing?.coCookRoles || {},
            lastModifiedBy: {
                id: currentUser.id,
                name: currentUser.name || 'Chef',
            },
            linkedRecipeIds: limitedLinked,
            inviteToken:
                existing?.inviteToken ||
                (payload as { inviteToken?: string }).inviteToken,
            updatedAt:
                (payload as { updatedAt?: string }).updatedAt ||
                new Date().toISOString(),
        };

        await redisClient.set(
            key,
            JSON.stringify(merged),
            'EX',
            DRAFT_TTL_SECONDS
        );

        await this.addToUserDrafts(currentUser.id, draftId);

        return merged;
    }

    /**
     * Joins a user to a shared draft via invite token atomically (B2, H2).
     */
    static async joinSharedDraft(
        draftId: string,
        token: string,
        currentUser: SafeUser
    ): Promise<{ success: boolean; error?: string; draft?: SharedDraft }> {
        const nowIso = new Date().toISOString();
        const draftKey = `draft:shared:${draftId}`;
        const userDraftsKey = `user:drafts:${currentUser.id}`;

        // Atomic join via Redis Lua script
        if (typeof redisClient.eval === 'function') {
            try {
                const evalResult = await redisClient.eval(
                    JOIN_SHARED_DRAFT_SCRIPT,
                    2,
                    draftKey,
                    userDraftsKey,
                    token,
                    currentUser.id,
                    MAX_CO_COOKS,
                    DRAFT_TTL_SECONDS,
                    nowIso,
                    USER_DRAFTS_TTL_SECONDS,
                    draftId
                );

                if (typeof evalResult === 'string') {
                    const parsed = JSON.parse(evalResult);
                    if (parsed.ok === 1 && parsed.draft) {
                        const normalizedDraft = this.normalizeSharedDraft(
                            parsed.draft
                        );
                        if (currentUser.id !== normalizedDraft.ownerId) {
                            normalizedDraft.coCookRoles =
                                normalizedDraft.coCookRoles || {};
                            if (!normalizedDraft.coCookRoles[currentUser.id]) {
                                normalizedDraft.coCookRoles[currentUser.id] =
                                    'editor';
                            }
                        }
                        await redisClient.set(
                            draftKey,
                            JSON.stringify(normalizedDraft),
                            'EX',
                            DRAFT_TTL_SECONDS
                        );
                        return { success: true, draft: normalizedDraft };
                    }
                    if (parsed.error) {
                        return { success: false, error: parsed.error };
                    }
                }
            } catch (err: unknown) {
                // If EVAL fails (e.g. lightweight mock environment), gracefully fall through to standard handler
                const message =
                    err instanceof Error ? err.message : String(err);
                logger.warn('DraftService.joinSharedDraft eval fallback', {
                    error: message,
                    draftId,
                });
            }
        }

        // Fallback for mock environments without EVAL support
        const raw = await redisClient.get(draftKey);
        if (!raw) {
            return { success: false, error: 'draft_not_found' };
        }

        let draft: SharedDraft;
        try {
            draft = JSON.parse(raw);
        } catch {
            return { success: false, error: 'invalid_draft_data' };
        }

        if (draft.inviteToken !== token) {
            return { success: false, error: 'invalid_invite_token' };
        }

        const coCooksSet = new Set<string>(
            Array.isArray(draft.coCooksIds) ? draft.coCooksIds : []
        );
        if (currentUser.id !== draft.ownerId) {
            if (
                !coCooksSet.has(currentUser.id) &&
                coCooksSet.size >= MAX_CO_COOKS
            ) {
                return { success: false, error: 'co_cook_limit_reached' };
            }
            coCooksSet.add(currentUser.id);
        }

        draft.coCooksIds = Array.from(coCooksSet);
        draft.updatedAt = nowIso;
        if (currentUser.id !== draft.ownerId) {
            draft.coCookRoles = draft.coCookRoles || {};
            if (!draft.coCookRoles[currentUser.id]) {
                draft.coCookRoles[currentUser.id] = 'editor';
            }
        }
        const normalizedDraft = this.normalizeSharedDraft(draft);

        await redisClient.set(
            draftKey,
            JSON.stringify(normalizedDraft),
            'EX',
            DRAFT_TTL_SECONDS
        );

        await this.addToUserDrafts(currentUser.id, draftId);

        return { success: true, draft: normalizedDraft };
    }

    /**
     * Deletes a shared draft and cleans up all related locks and user lists.
     */
    static async deleteSharedDraft(
        draftId: string,
        currentUser: SafeUser
    ): Promise<boolean> {
        const key = `draft:shared:${draftId}`;
        const raw = await redisClient.get(key);
        let participants: string[] = [currentUser.id];

        if (raw) {
            let draft: SharedDraft;
            try {
                draft = JSON.parse(raw);
            } catch {
                throw new Error('CORRUPTED_DRAFT_DATA');
            }

            if (draft.ownerId && draft.ownerId !== currentUser.id) {
                throw new Error('ONLY_OWNER_CAN_DELETE');
            }

            participants = Array.from(
                new Set([
                    currentUser.id,
                    draft.ownerId,
                    ...(draft.coCooksIds || []),
                ])
            ).filter(Boolean);
        }

        await Promise.all([
            redisClient.del(key),
            redisClient.del(`draft:user:${currentUser.id}:${draftId}`),
            this.removeFromSoloDrafts(currentUser.id, draftId),
            releaseAllLocks(draftId),
        ]);

        await Promise.all(
            participants.map(async (uid) => {
                await this.removeFromUserDrafts(uid, draftId);
            })
        );

        return true;
    }

    /**
     * Updates the role of an active co-cook on a shared draft (owner only).
     */
    static async updateCoCookRole(
        draftId: string,
        targetUserId: string,
        role: CoCookRole,
        currentUser: SafeUser
    ): Promise<SharedDraft> {
        const key = `draft:shared:${draftId}`;
        const raw = await redisClient.get(key);
        if (!raw) {
            throw new Error('DRAFT_NOT_FOUND');
        }

        let draft: SharedDraft;
        try {
            draft = this.normalizeSharedDraft(JSON.parse(raw));
        } catch {
            throw new Error('CORRUPTED_DRAFT_DATA');
        }

        if (draft.ownerId && draft.ownerId !== currentUser.id) {
            throw new Error('ONLY_OWNER_CAN_MANAGE_ROLES');
        }

        if (draft.ownerId === targetUserId) {
            throw new Error('CANNOT_CHANGE_OWNER_ROLE');
        }

        if (!draft.coCooksIds || !draft.coCooksIds.includes(targetUserId)) {
            throw new Error('USER_NOT_A_CO_COOK');
        }

        if (role !== 'editor' && role !== 'viewer') {
            throw new Error('INVALID_ROLE');
        }

        draft.coCookRoles = draft.coCookRoles || {};
        draft.coCookRoles[targetUserId] = role;
        draft.updatedAt = new Date().toISOString();

        await redisClient.set(
            key,
            JSON.stringify(draft),
            'EX',
            DRAFT_TTL_SECONDS
        );

        if (role === 'viewer') {
            await releaseAllLocks(draftId);
        }

        return draft;
    }

    /**
     * Removes an active collaborator from a shared draft (owner or self).
     */
    static async removeCollaborator(
        draftId: string,
        targetUserId: string,
        currentUser: SafeUser
    ): Promise<SharedDraft> {
        const key = `draft:shared:${draftId}`;
        const raw = await redisClient.get(key);
        if (!raw) {
            throw new Error('DRAFT_NOT_FOUND');
        }

        let draft: SharedDraft;
        try {
            draft = this.normalizeSharedDraft(JSON.parse(raw));
        } catch {
            throw new Error('CORRUPTED_DRAFT_DATA');
        }

        const isOwner = draft.ownerId === currentUser.id;
        const isSelf = currentUser.id === targetUserId;

        if (!isOwner && !isSelf) {
            throw new Error('UNAUTHORIZED_COLLABORATOR_REMOVAL');
        }

        if (draft.ownerId === targetUserId) {
            throw new Error('CANNOT_REMOVE_OWNER');
        }

        draft.coCooksIds = (draft.coCooksIds || []).filter(
            (id) => id !== targetUserId
        );
        if (draft.coCookRoles && draft.coCookRoles[targetUserId]) {
            delete draft.coCookRoles[targetUserId];
        }
        draft.updatedAt = new Date().toISOString();

        await Promise.all([
            redisClient.set(
                key,
                JSON.stringify(draft),
                'EX',
                DRAFT_TTL_SECONDS
            ),
            this.removeFromUserDrafts(targetUserId, draftId),
            releaseAllLocks(draftId),
        ]);

        return draft;
    }

    /**
     * Adds an active collaborator directly to a shared draft (owner only).
     */
    static async addCollaborator(
        draftId: string,
        targetUserId: string,
        currentUser: SafeUser,
        role: CoCookRole = 'editor'
    ): Promise<SharedDraft> {
        const key = `draft:shared:${draftId}`;
        const raw = await redisClient.get(key);
        let draft: SharedDraft;

        if (!raw) {
            const soloDraft = await this.getSingleUserDraft(
                currentUser.id,
                draftId
            );
            if (!soloDraft) {
                throw new Error('DRAFT_NOT_FOUND');
            }
            await this.deleteSingleUserDraft(currentUser.id, draftId);
            const inviteToken = crypto.randomBytes(16).toString('hex');
            draft = await this.saveSharedDraft(
                draftId,
                {
                    ...soloDraft,
                    draftId,
                    inviteToken,
                },
                currentUser
            );
        } else {
            try {
                draft = this.normalizeSharedDraft(JSON.parse(raw));
            } catch {
                throw new Error('CORRUPTED_DRAFT_DATA');
            }
        }

        if (draft.ownerId && draft.ownerId !== currentUser.id) {
            throw new Error('ONLY_OWNER_CAN_ADD_COLLABORATORS');
        }

        if (draft.ownerId === targetUserId) {
            throw new Error('CANNOT_ADD_OWNER');
        }

        const coCooksList = Array.isArray(draft.coCooksIds)
            ? draft.coCooksIds
            : [];
        if (coCooksList.includes(targetUserId)) {
            throw new Error('COLLABORATOR_ALREADY_EXISTS');
        }

        if (coCooksList.length >= MAX_CO_COOKS) {
            throw new Error('CO_COOK_LIMIT_REACHED');
        }

        draft.coCooksIds = [...coCooksList, targetUserId];
        draft.coCookRoles = draft.coCookRoles || {};
        draft.coCookRoles[targetUserId] =
            role === 'viewer' ? 'viewer' : 'editor';
        draft.updatedAt = new Date().toISOString();

        await Promise.all([
            redisClient.set(
                key,
                JSON.stringify(draft),
                'EX',
                DRAFT_TTL_SECONDS
            ),
            this.addToUserDrafts(targetUserId, draftId),
        ]);

        return draft;
    }

    /**
     * Regenerates the secret invite token for a shared draft, invalidating old links.
     */
    static async regenerateInviteToken(
        draftId: string,
        currentUser: SafeUser,
        baseUrl: string = 'http://localhost:3000'
    ): Promise<{ inviteToken: string; shareUrl: string; draft: SharedDraft }> {
        const key = `draft:shared:${draftId}`;
        const raw = await redisClient.get(key);
        if (!raw) {
            throw new Error('DRAFT_NOT_FOUND');
        }

        let draft: SharedDraft;
        try {
            draft = this.normalizeSharedDraft(JSON.parse(raw));
        } catch {
            throw new Error('CORRUPTED_DRAFT_DATA');
        }

        if (draft.ownerId && draft.ownerId !== currentUser.id) {
            throw new Error('ONLY_OWNER_CAN_REGENERATE_TOKEN');
        }

        const newInviteToken = crypto.randomBytes(16).toString('hex');
        draft.inviteToken = newInviteToken;
        draft.updatedAt = new Date().toISOString();

        await redisClient.set(
            key,
            JSON.stringify(draft),
            'EX',
            DRAFT_TTL_SECONDS
        );

        const shareUrl = `${baseUrl}/api/draft/join?draft=${draftId}&token=${newInviteToken}`;
        return { inviteToken: newInviteToken, shareUrl, draft };
    }

    /**
     * Cleans up a shared or solo draft and locks when a recipe is published.
     */
    static async cleanUpDraftOnPublish(
        draftId: string,
        userId?: string
    ): Promise<void> {
        const key = `draft:shared:${draftId}`;
        try {
            const raw = await redisClient.get(key);
            let participants: string[] = [];
            if (raw) {
                try {
                    const draft: SharedDraft = JSON.parse(raw);
                    participants = Array.from(
                        new Set([draft.ownerId, ...(draft.coCooksIds || [])])
                    ).filter(Boolean);
                } catch (parseError: unknown) {
                    const parseMessage =
                        parseError instanceof Error
                            ? parseError.message
                            : String(parseError);
                    logger.warn(
                        'DraftService.cleanUpDraftOnPublish corrupted draft data',
                        {
                            draftId,
                            error: parseMessage,
                        }
                    );
                }
            }

            if (userId && !participants.includes(userId)) {
                participants.push(userId);
            }

            await Promise.all([redisClient.del(key), releaseAllLocks(draftId)]);

            if (participants.length > 0) {
                await Promise.all(
                    participants.map(async (uid) => {
                        await this.deleteSingleUserDraft(uid, draftId);
                    })
                );
            }
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.cleanUpDraftOnPublish error', {
                error: message,
                draftId,
                userId,
            });
        }
    }

    /**
     * Single-user draft helpers (M1 deprecated legacy un-indexed keys).
     */
    static async getSingleUserDraft(
        userId: string,
        slotId?: string
    ): Promise<SingleDraft | SharedDraft | null> {
        if (slotId) {
            const raw = await redisClient.get(`draft:user:${userId}:${slotId}`);
            if (!raw) return null;
            try {
                const parsed = JSON.parse(raw);
                return this.normalizeSingleDraft(parsed);
            } catch {
                return null;
            }
        }

        // When no slotId is specified, load the user's most recently modified draft
        const allDrafts = await this.getAllUserDrafts(userId);
        if (allDrafts && allDrafts.length > 0) {
            const latest = allDrafts[0];
            if (latest.type === 'shared') {
                return await this.getSharedDraft(latest.draftId, userId);
            }
            const soloRaw = await redisClient.get(
                `draft:user:${userId}:${latest.draftId}`
            );
            if (soloRaw) {
                try {
                    const parsed = JSON.parse(soloRaw);
                    return this.normalizeSingleDraft(parsed);
                } catch {
                    // Fallback to latest summary
                }
            }
            return latest;
        }

        return null;
    }

    private static async saveSingleUserDraftWithQuota(
        userId: string,
        draftId: string,
        serialized: string
    ): Promise<boolean> {
        const draftKey = `draft:user:${userId}:${draftId}`;
        const soloIndexKey = `user:solo-drafts:${userId}`;
        const combinedIndexKey = `user:drafts:${userId}`;
        const draftKeyPrefix = `draft:user:${userId}:`;

        if (typeof redisClient.eval === 'function') {
            const result = await redisClient.eval(
                SAVE_SOLO_DRAFT_SCRIPT,
                3,
                draftKey,
                soloIndexKey,
                combinedIndexKey,
                draftId,
                serialized,
                SOLO_DRAFT_TTL_SECONDS,
                MAX_SOLO_DRAFT_SLOTS,
                USER_DRAFTS_TTL_SECONDS,
                draftKeyPrefix
            );
            return Number(result) === 1;
        }

        // Fallback for lightweight Redis mocks that do not implement EVAL
        const [existingRaw, initialSoloIds] = await Promise.all([
            redisClient.get(draftKey),
            this.getSoloDraftIds(userId),
        ]);
        const soloIds = new Set(initialSoloIds);

        const currentSoloList = Array.from(soloIds);
        const soloDrafts = await Promise.all(
            currentSoloList.map((id) =>
                redisClient.get(`${draftKeyPrefix}${id}`)
            )
        );
        currentSoloList.forEach((id, idx) => {
            if (!soloDrafts[idx]) {
                soloIds.delete(id);
            }
        });

        if (!existingRaw && soloIds.size >= MAX_SOLO_DRAFT_SLOTS) {
            return false;
        }

        await redisClient.set(
            draftKey,
            serialized,
            'EX',
            SOLO_DRAFT_TTL_SECONDS
        );
        soloIds.add(draftId);

        if (typeof redisClient.sadd === 'function') {
            await redisClient.sadd(soloIndexKey, ...Array.from(soloIds));
            if (typeof redisClient.expire === 'function') {
                await redisClient.expire(soloIndexKey, SOLO_DRAFT_TTL_SECONDS);
            }
        }
        await this.addToUserDrafts(userId, draftId);
        return true;
    }

    static async saveSingleUserDraft(
        userId: string,
        data: SingleDraft,
        slotId?: string
    ): Promise<string> {
        const id = slotId || crypto.randomUUID();

        let existing: SingleDraft | null = null;
        if (slotId) {
            existing = (await this.getSingleUserDraft(
                userId,
                slotId
            )) as SingleDraft | null;
        }

        const nowIso = new Date().toISOString();
        const sanitized = sanitizeDraftPayload(data);
        const createdAt =
            existing?.createdAt || (data.createdAt as string) || nowIso;
        const updatedAt = data.updatedAt || nowIso;

        const merged: SingleDraft = {
            ...existing,
            ...sanitized,
            draftId: id,
            type: 'solo',
            ownerId: userId,
            createdAt,
            updatedAt,
            ingredients:
                sanitized.ingredients !== undefined &&
                Array.isArray(sanitized.ingredients)
                    ? sanitized.ingredients
                    : Array.isArray(existing?.ingredients)
                      ? existing.ingredients
                      : [],
            steps:
                sanitized.steps !== undefined && Array.isArray(sanitized.steps)
                    ? sanitized.steps
                    : Array.isArray(existing?.steps)
                      ? existing.steps
                      : [],
            categories:
                sanitized.categories !== undefined &&
                Array.isArray(sanitized.categories)
                    ? sanitized.categories
                    : Array.isArray(existing?.categories)
                      ? existing.categories
                      : [],
            mealTypes:
                sanitized.mealTypes !== undefined &&
                Array.isArray(sanitized.mealTypes)
                    ? sanitized.mealTypes
                    : Array.isArray(existing?.mealTypes)
                      ? existing.mealTypes
                      : [],
        };

        // Mutate caller's data object with assigned draftId and updatedAt
        data.draftId = id;
        data.updatedAt = updatedAt;
        if (!data.createdAt) {
            data.createdAt = createdAt;
        }

        const serialized = JSON.stringify(merged);
        const saved = await this.saveSingleUserDraftWithQuota(
            userId,
            id,
            serialized
        );
        if (!saved) {
            throw new Error('MAX_SOLO_DRAFTS_REACHED');
        }

        return id;
    }

    static async deleteSingleUserDraft(
        userId: string,
        slotId?: string
    ): Promise<boolean> {
        if (slotId) {
            const del = await redisClient.del(`draft:user:${userId}:${slotId}`);
            await Promise.all([
                this.removeFromUserDrafts(userId, slotId),
                this.removeFromSoloDrafts(userId, slotId),
            ]);

            return Boolean(del);
        } else {
            const [combinedIds, indexedSoloIds] = await Promise.all([
                this.getUserDraftIds(userId),
                this.getSoloDraftIds(userId),
            ]);

            const soloIds = Array.from(
                new Set([...combinedIds, ...indexedSoloIds])
            );
            let deletedAny = false;

            const deletionResults = await Promise.all(
                soloIds.map(async (id) => {
                    const soloKey = `draft:user:${userId}:${id}`;
                    const raw = await redisClient.get(soloKey);
                    if (raw) {
                        await redisClient.del(soloKey);
                        await Promise.all([
                            this.removeFromUserDrafts(userId, id),
                            this.removeFromSoloDrafts(userId, id),
                        ]);
                        return true;
                    }
                    return false;
                })
            );

            if (deletionResults.some(Boolean)) {
                deletedAny = true;
            }

            await redisClient.del(`user:solo-drafts:${userId}`);
            return deletedAny;
        }
    }

    private static pickForkSummaryFields(
        draft: Pick<
            SharedDraft | SingleDraft,
            'forkedFromRecipeId' | 'forkedFromTitle'
        >
    ): Pick<DraftSummary, 'forkedFromRecipeId' | 'forkedFromTitle'> {
        if (!draft.forkedFromRecipeId) {
            return {};
        }
        return {
            forkedFromRecipeId: draft.forkedFromRecipeId,
            ...(draft.forkedFromTitle
                ? { forkedFromTitle: draft.forkedFromTitle }
                : {}),
        };
    }

    static async getAllUserDrafts(userId: string): Promise<DraftSummary[]> {
        const draftIds = await this.getUserDraftIds(userId);
        const uniqueDraftIds = Array.from(new Set(draftIds));

        const draftItems = await Promise.all(
            uniqueDraftIds.map(async (id): Promise<DraftSummary | null> => {
                const shared = await this.getSharedDraft(id, userId);
                if (shared) {
                    const updatedAt =
                        shared.updatedAt || new Date().toISOString();
                    return {
                        draftId: shared.draftId,
                        type: 'shared',
                        title: shared.title,
                        description: shared.description,
                        categories: shared.categories,
                        ingredients: shared.ingredients,
                        steps: shared.steps,
                        method: shared.method,
                        coCooksIds: shared.coCooksIds || [],
                        coCookRoles: shared.coCookRoles,
                        ownerId: shared.ownerId,
                        ownerName: shared.ownerName,
                        updatedAt,
                        imageSrc: shared.imageSrc,
                        ...this.pickForkSummaryFields(shared),
                    };
                }

                const soloRaw = await redisClient.get(
                    `draft:user:${userId}:${id}`
                );
                if (soloRaw) {
                    try {
                        const parsed = JSON.parse(soloRaw);
                        const solo: SingleDraft =
                            this.normalizeSingleDraft(parsed);
                        const updatedAt =
                            solo.updatedAt ||
                            solo.createdAt ||
                            new Date().toISOString();
                        return {
                            draftId: id,
                            type: 'solo',
                            title: solo.title,
                            description: solo.description,
                            categories: solo.categories || [],
                            ingredients: solo.ingredients || [],
                            steps: solo.steps || [],
                            method: solo.method,
                            coCooksIds: solo.coCooksIds || [],
                            ownerId: solo.ownerId || userId,
                            ownerName: solo.ownerName,
                            updatedAt,
                            imageSrc: solo.imageSrc,
                            ...this.pickForkSummaryFields(solo),
                        };
                    } catch {
                        return null;
                    }
                } else {
                    await Promise.all([
                        this.removeFromUserDrafts(userId, id),
                        this.removeFromSoloDrafts(userId, id),
                    ]);
                    return null;
                }
            })
        );

        const results = draftItems.filter((item): item is DraftSummary =>
            Boolean(item)
        );

        results.sort((a, b) => {
            const aDate = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
            const bDate = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
            return bDate - aDate;
        });

        return results;
    }

    /**
     * Removes all Redis drafts and collaborator references for a deleted user (GDPR Art. 17).
     */
    static async cleanupUserDrafts(userId: string): Promise<void> {
        try {
            const [userDraftIds, soloDraftIds] = await Promise.all([
                this.getUserDraftIds(userId),
                this.getSoloDraftIds(userId),
            ]);

            const allDraftIds = Array.from(
                new Set([...userDraftIds, ...soloDraftIds])
            );

            await Promise.all(
                allDraftIds.map(async (draftId) => {
                    await redisClient.del(`draft:user:${userId}:${draftId}`);

                    const sharedKey = `draft:shared:${draftId}`;
                    const raw = await redisClient.get(sharedKey);
                    if (!raw) return;

                    let draft: SharedDraft;
                    try {
                        draft = this.normalizeSharedDraft(JSON.parse(raw));
                    } catch {
                        return;
                    }

                    if (draft.ownerId === userId) {
                        const participants = Array.from(
                            new Set([userId, ...(draft.coCooksIds || [])])
                        ).filter(Boolean);
                        await Promise.all([
                            redisClient.del(sharedKey),
                            releaseAllLocks(draftId),
                            ...participants.map((uid) =>
                                this.removeFromUserDrafts(uid, draftId)
                            ),
                        ]);
                    } else {
                        const coCooksSet = new Set(draft.coCooksIds || []);
                        if (coCooksSet.delete(userId)) {
                            draft.coCooksIds = Array.from(coCooksSet);
                            if (
                                draft.coCookRoles &&
                                draft.coCookRoles[userId]
                            ) {
                                delete draft.coCookRoles[userId];
                            }
                            if (draft.lastModifiedBy?.id === userId) {
                                draft.lastModifiedBy = {
                                    id: draft.ownerId,
                                    name: draft.ownerName || 'Chef',
                                };
                            }
                            draft.updatedAt = new Date().toISOString();
                            await redisClient.set(
                                sharedKey,
                                JSON.stringify(draft),
                                'EX',
                                DRAFT_TTL_SECONDS
                            );
                        }
                    }
                })
            );

            await Promise.all([
                redisClient.del(`draft:user:${userId}`),
                redisClient.del(`user:drafts:${userId}`),
                redisClient.del(`user:solo-drafts:${userId}`),
            ]);
        } catch (error: unknown) {
            const message =
                error instanceof Error ? error.message : String(error);
            logger.error('DraftService.cleanupUserDrafts error', {
                error: message,
                userId,
            });
        }
    }
}
