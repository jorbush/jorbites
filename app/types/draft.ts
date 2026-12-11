import { SafeUser, SafeRecipe } from '@/app/types';

export interface BaseDraft {
    draftId?: string;
    type?: 'solo' | 'shared';
    inviteToken?: string;
    ownerId?: string;
    ownerName?: string;
    coCooksIds?: string[];
    coCookRoles?: Record<string, CoCookRole>;
    lastModifiedBy?: { id: string; name?: string };
    title?: string;
    description?: string;
    categories?: string[];
    mealTypes?: string[];
    method?: string;
    imageSrc?: string;
    imageSrc1?: string;
    imageSrc2?: string;
    imageSrc3?: string;
    ingredients?: string[];
    steps?: string[];
    minutes?: number;
    prepTime?: number | null;
    cookTime?: number | null;
    linkedRecipeIds?: string[];
    youtubeUrl?: string | null;
    questId?: string | null;
    forkedFromRecipeId?: string | null;
    forkedFromTitle?: string | null;
    forkedFromIngredients?: string[];
    forkedFromSteps?: string[];
    currentStep?: number;
    createdAt?: string;
    updatedAt?: string;
    coCooks?: SafeUser[];
    linkedRecipes?: SafeRecipe[];
}

export type CoCookRole = 'editor' | 'viewer';

export interface DraftCollaborator {
    id: string;
    name: string;
    email?: string;
    image?: string | null;
    role: CoCookRole;
    isOwner: boolean;
}

export interface SharedDraft extends BaseDraft {
    draftId: string;
    ownerId: string;
    ownerName: string;
    coCooksIds: string[];
    coCookRoles?: Record<string, CoCookRole>;
    updatedAt: string;
}

export interface SingleDraft extends BaseDraft {
    // Single drafts can have optional draftId before being assigned or saved
}

/** Lightweight draft view for card rendering in DraftsModal */
export interface DraftSummary {
    draftId: string;
    type: 'solo' | 'shared';
    title?: string;
    description?: string;
    categories?: string[];
    ingredients?: string[];
    steps?: string[];
    method?: string;
    coCooksIds: string[];
    coCookRoles?: Record<string, CoCookRole>;
    ownerId: string;
    ownerName?: string;
    updatedAt: string;
    imageSrc?: string;
    forkedFromRecipeId?: string | null;
    forkedFromTitle?: string | null;
}

/** TTL information for draft display */
export interface DraftTTLInfo {
    /** Human-readable label fallback e.g. "Expires in 5 days" */
    label: string;
    /** True when TTL < 24 hours */
    isExpiringSoon: boolean;
    /** Remaining time in seconds */
    remainingSeconds: number;
    /** Translation key for i18n pluralization */
    key?: string;
    /** Count value for i18n pluralization */
    count?: number;
}

/** Step completion progress for a draft */
export interface DraftProgress {
    /** Number of steps with content */
    completedSteps: number;
    /** Total number of wizard steps (7) */
    totalSteps: number;
    /** Completion percentage 0-100 */
    percentage: number;
    /** Per-step completion status */
    stepDetails: { step: number; name: string; completed: boolean }[];
}

/** Union type representing either a solo or shared draft record */
export type DraftData = SingleDraft | SharedDraft;

/** Payload sent to draft create and update API endpoints */
export type SaveDraftPayload = Partial<BaseDraft>;
