import {
    Recipe,
    User,
    Comment,
    Cooksnap,
    Workshop,
    WorkshopParticipant,
    List,
    WeeklyChallenge,
    Planning,
    PlanningMeal,
    Quest,
    Certificate,
} from '@prisma/client';

export type SafeUserPreview = Pick<SafeUser, 'id' | 'name' | 'image'>;

export type SafeRecipePreview = Pick<SafeRecipe, 'id' | 'title' | 'imageSrc'>;

export type SafeQuest = Omit<Quest, 'createdAt' | 'updatedAt'> & {
    createdAt: string;
    updatedAt: string;
    user?: SafeUser;
    recipes?: Array<SafeRecipe & { user?: SafeUser }>;
};

export type SafeQuestPreview = Omit<Quest, 'createdAt' | 'updatedAt'> & {
    createdAt: string;
    updatedAt: string;
    user?: SafeUserPreview;
    recipes?: SafeRecipePreview[];
};

export type SafeWeeklyChallenge = Omit<
    WeeklyChallenge,
    'startDate' | 'endDate' | 'createdAt' | 'updatedAt'
> & {
    startDate: string;
    endDate: string;
    createdAt: string;
    updatedAt: string;
};

export interface GanttRow {
    ingredient: string;
    group: number;
}

export interface GanttColumn {
    action: string;
    rowSpan: [number, number];
    colIndex: number;
}

export interface GanttTable {
    preSteps: string[];
    rows: GanttRow[];
    columns: GanttColumn[];
}

export type SafeRecipe = Omit<
    Recipe,
    | 'createdAt'
    | 'coCooksIds'
    | 'linkedRecipeIds'
    | 'listIds'
    | 'youtubeUrl'
    | 'questId'
    | 'averageRating'
    | 'ratingCount'
    | 'calories'
    | 'recipeCuisine'
    | 'recipeYield'
    | 'prepTime'
    | 'cookTime'
    | 'ganttTable'
    | 'difficulty'
    | 'protein'
    | 'carbohydrates'
    | 'fat'
    | 'saturatedFat'
    | 'fiber'
    | 'sugar'
    | 'sodium'
    | 'dietaryTags'
    | 'allergens'
    | 'mealTypes'
    | 'forkedFromRecipeId'
> & {
    createdAt: string;
    coCooksIds?: string[];
    linkedRecipeIds?: string[];
    listIds?: string[];
    youtubeUrl?: string | null;
    questId?: string | null;
    averageRating?: number;
    ratingCount?: number;
    calories?: number | null;
    recipeCuisine?: string | null;
    recipeYield?: number | null;
    prepTime?: number | null;
    cookTime?: number | null;
    ganttTable?: GanttTable | null;
    difficulty?: string | null;
    protein?: number | null;
    carbohydrates?: number | null;
    fat?: number | null;
    saturatedFat?: number | null;
    fiber?: number | null;
    sugar?: number | null;
    sodium?: number | null;
    dietaryTags?: string[];
    allergens?: string[];
    mealTypes?: string[];
    forkedFromRecipeId?: string | null;
    forkedFromRecipe?: {
        id: string;
        title: string;
        imageSrc?: string;
        user?: {
            id: string;
            name: string | null;
            image?: string | null;
        } | null;
    } | null;
};

export type CommentAuthor = Pick<
    SafeUser,
    'id' | 'name' | 'image' | 'verified' | 'level' | 'badges'
>;

export type SafeComment = Omit<Comment, 'createdAt'> & {
    createdAt: string;
    user: CommentAuthor;
    rating?: number | null;
    isCooked?: boolean;
    imageSrc?: string | null;
};

export type SafeCooksnap = Omit<Cooksnap, 'createdAt' | 'updatedAt'> & {
    createdAt: string;
    updatedAt: string;
    user: CommentAuthor;
};

export type SafeUser = Omit<
    User,
    | 'createdAt'
    | 'updatedAt'
    | 'emailVerified'
    | 'hashedPassword'
    | 'resetToken'
    | 'resetTokenExpiry'
    | 'twoFactorEnabled'
    | 'twoFactorSecret'
    | 'twoFactorBackupCodes'
    | 'twoFactorLastUsedStep'
    | 'tokenVersion'
    | 'email'
    | 'favoriteIds'
    | 'savedPlanningIds'
    | 'pinnedRecipeIds'
    | 'emailNotifications'
    | 'language'
    | 'notificationPreferences'
    | 'profilePreferences'
    | 'bio'
    | 'websiteUrl'
    | 'instagram'
    | 'twitter'
    | 'youtube'
    | 'tiktok'
> & {
    createdAt?: string;
    updatedAt?: string;
    emailVerified?: string | null;
    email?: string | null;
    favoriteIds?: string[];
    savedPlanningIds?: string[];
    pinnedRecipeIds?: string[];
    emailNotifications?: boolean;
    twoFactorEnabled?: boolean;
    language?: string | null;
    recipeCount?: number | null | undefined;
    likesReceived?: number | null | undefined;
    recipesThisYear?: number | null | undefined;
    recipesThisMonth?: number | null | undefined;
    totalCookingTime?: number | null | undefined;
    avgLikesPerRecipe?: number | null | undefined;
    mostUsedCategory?: string | null | undefined;
    mostUsedMethod?: string | null | undefined;
    badges?: string[];
    bio?: string | null;
    websiteUrl?: string | null;
    instagram?: string | null;
    twitter?: string | null;
    youtube?: string | null;
    tiktok?: string | null;
    notificationPreferences?: {
        social?: boolean;
        newContent?: boolean;
        eventsAndChallenges?: boolean;
        quests?: boolean;
        voting?: boolean;
        achievements?: boolean;
    } | null;
    profilePreferences?: ProfilePreferences | null;
};

export type ProfilePreferences = {
    showStats?: boolean;
    showActivityGraph?: boolean;
    showArticles?: boolean;
    showLists?: boolean;
    showQuests?: boolean;
    showPlannings?: boolean;
};

export type SafeWorkshop = Omit<
    Workshop,
    'date' | 'createdAt' | 'updatedAt'
> & {
    date: string;
    createdAt: string;
    updatedAt: string;
    currency?: string;
    host?: SafeUser;
    participants?: SafeWorkshopParticipant[];
};

export type SafeWorkshopParticipant = Omit<WorkshopParticipant, 'joinedAt'> & {
    joinedAt: string;
};

export type SafeListRecipePreview = SafeRecipePreview;

export type SafeList = Omit<List, 'createdAt' | 'updatedAt'> & {
    createdAt: string;
    updatedAt: string;
    user?: SafeUser;
    recipes?: SafeListRecipePreview[];
};

export type SafeListPreview = Omit<List, 'createdAt' | 'updatedAt'> & {
    createdAt: string;
    updatedAt: string;
    user?: SafeUserPreview;
    recipes?: SafeRecipePreview[];
};

export type SafePlanningMeal = Omit<PlanningMeal, 'id' | 'planningId'> & {
    id: string;
    planningId: string;
    recipe?: SafeRecipe & { user?: SafeUser };
};

export type SafePlanningMealPreview = Omit<
    PlanningMeal,
    'id' | 'planningId'
> & {
    id: string;
    planningId: string;
    recipe?: SafeRecipePreview;
};

export type SafePlanning = Omit<
    Planning,
    | 'createdAt'
    | 'updatedAt'
    | 'targetCalories'
    | 'targetProtein'
    | 'targetCarbohydrates'
    | 'targetFat'
> & {
    createdAt: string;
    updatedAt: string;
    targetCalories?: number | null;
    targetProtein?: number | null;
    targetCarbohydrates?: number | null;
    targetFat?: number | null;
    user?: SafeUser;
    meals?: SafePlanningMeal[];
};

export type SafePlanningPreview = Omit<
    Planning,
    | 'createdAt'
    | 'updatedAt'
    | 'targetCalories'
    | 'targetProtein'
    | 'targetCarbohydrates'
    | 'targetFat'
> & {
    createdAt: string;
    updatedAt: string;
    targetCalories?: number | null;
    targetProtein?: number | null;
    targetCarbohydrates?: number | null;
    targetFat?: number | null;
    user?: SafeUserPreview;
    meals?: SafePlanningMealPreview[];
};

export type ProfileLoadedCollections = {
    lists: boolean;
    quests: boolean;
    plannings: boolean;
};

export type PublicCertificateUser = {
    id: string;
    name: string | null;
    image: string | null;
};

export type SafeCertificate = Omit<
    Certificate,
    'issuedAt' | 'createdAt' | 'updatedAt'
> & {
    issuedAt: string;
    createdAt: string;
    updatedAt: string;
    user?: PublicCertificateUser;
};

export * from './draft';
export * from './recipeModal';
