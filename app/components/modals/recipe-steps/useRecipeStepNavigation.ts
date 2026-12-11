'use client';

import type { Dispatch, SetStateAction, MouseEvent } from 'react';
import { useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import axios from 'axios';
import { toast } from 'react-hot-toast';
import {
    SubmitHandler,
    FieldValues,
    UseFormReset,
    UseFormGetValues,
} from 'react-hook-form';
import { TFunction } from 'i18next';
import { STEPS, STEPS_LENGTH } from '@/app/utils/constants';
import type { DraftData, RecipeModalStateLike } from '@/app/types';
import {
    processIngredientsOnStepAdvance,
    processStepsOnStepAdvance,
} from './recipeStepProcessors';
import { validateRemixContent } from '@/app/utils/recipeRemixValidation';

export interface UseRecipeStepNavigationProps {
    step: number;
    setStep: Dispatch<SetStateAction<number>>;
    recipeModal: RecipeModalStateLike;
    draftData?: Partial<DraftData> | null;
    isDirty?: boolean;
    mutateDraft?: (() => Promise<unknown>) | null;
    saveDraft: (stepOverride?: number | MouseEvent) => Promise<boolean>;
    deleteDraft: () => Promise<void>;
    reset: UseFormReset<FieldValues>;
    imageSrc: string;
    ingredientsInputMode: 'list' | 'text';
    stepsInputMode: 'list' | 'text';
    setIngredients: (ingredients: string[]) => void;
    setSteps: (steps: string[]) => void;
    setIngredientsInputMode: (mode: 'list' | 'text') => void;
    setStepsInputMode: (mode: 'list' | 'text') => void;
    setCustomValue: (id: string, value: unknown) => void;
    getValues: UseFormGetValues<FieldValues>;
    isCurrentStepLocked: boolean;
    isViewer?: boolean;
    t: TFunction;
    refresh?: () => void;
}

export function useRecipeStepNavigation({
    step,
    setStep,
    recipeModal,
    draftData,
    isDirty = false,
    mutateDraft,
    saveDraft,
    deleteDraft,
    reset,
    imageSrc,
    ingredientsInputMode,
    stepsInputMode,
    setIngredients,
    setSteps,
    setIngredientsInputMode,
    setStepsInputMode,
    setCustomValue,
    getValues,
    isCurrentStepLocked,
    isViewer = false,
    t,
    refresh,
}: UseRecipeStepNavigationProps) {
    const { push } = useRouter() || {};
    const [isLoading, setIsLoading] = useState(false);
    const isForkMode = Boolean(recipeModal.forkRecipeData);
    const hasSavedDraft = Boolean(getValues('draftId') || draftData?.draftId);
    const shouldAutoSaveOnStepChange =
        process.env.NODE_ENV === 'production' &&
        !recipeModal.isEditMode &&
        (!isForkMode || isDirty || hasSavedDraft);

    const onBack = async () => {
        if (shouldAutoSaveOnStepChange) {
            await saveDraft(step - 1);
        }
        setStep((value) => Math.max(value - 1, 0));
        if (mutateDraft) {
            void mutateDraft();
        }
    };

    const onNext = () => {
        if (step >= STEPS_LENGTH - 1) {
            return false;
        }

        if (step === STEPS.INGREDIENTS) {
            const ok = processIngredientsOnStepAdvance({
                ingredientsInputMode,
                getValues,
                setIngredients,
                setIngredientsInputMode,
                setCustomValue,
                isCurrentStepLocked,
                t,
            });
            if (!ok) return false;
        }

        if (step === STEPS.STEPS) {
            const ok = processStepsOnStepAdvance({
                stepsInputMode,
                getValues,
                setSteps,
                setStepsInputMode,
                setCustomValue,
                isCurrentStepLocked,
                t,
            });
            if (!ok) return false;
        }

        setStep((value) => value + 1);
        if (mutateDraft) {
            void mutateDraft();
        }
        return true;
    };

    const onSubmit: SubmitHandler<FieldValues> = async (data) => {
        if (isViewer && step === STEPS.IMAGES) {
            return;
        }

        if (step !== STEPS.IMAGES) {
            const success = onNext();
            if (success && shouldAutoSaveOnStepChange) {
                await saveDraft(step + 1);
            }
            return;
        }

        if (
            process.env.NEXT_PUBLIC_SKIP_IMAGE_VALIDATION !== 'true' &&
            imageSrc === ''
        ) {
            toast.error('You must upload an image');
            return;
        }

        const remixSourceIngredients =
            recipeModal.forkRecipeData?.ingredients ??
            draftData?.forkedFromIngredients;
        const remixSourceSteps =
            recipeModal.forkRecipeData?.steps ?? draftData?.forkedFromSteps;
        const isRemixSubmission = Boolean(
            isForkMode ||
            data.forkedFromRecipeId ||
            draftData?.forkedFromRecipeId
        );

        if (
            isRemixSubmission &&
            (Array.isArray(remixSourceIngredients) ||
                Array.isArray(remixSourceSteps))
        ) {
            const { hasModifiedIngredients, hasModifiedSteps, isValidRemix } =
                validateRemixContent(
                    data.ingredients,
                    data.steps,
                    remixSourceIngredients,
                    remixSourceSteps
                );

            if (!isValidRemix) {
                if (!hasModifiedIngredients && !hasModifiedSteps) {
                    toast.error(
                        t('remix_validation_both_required') ||
                            'A recipe remix must include changes to both the ingredients and preparation steps of the original recipe.'
                    );
                    setStep(STEPS.INGREDIENTS);
                } else if (!hasModifiedIngredients) {
                    toast.error(
                        t('remix_validation_ingredients_required') ||
                            'A recipe remix must include changes to the ingredients of the original recipe.'
                    );
                    setStep(STEPS.INGREDIENTS);
                } else {
                    toast.error(
                        t('remix_validation_steps_required') ||
                            'A recipe remix must include changes to the preparation steps of the original recipe.'
                    );
                    setStep(STEPS.STEPS);
                }
                return;
            }
        }

        setIsLoading(true);

        try {
            let createdRecipeId: string | null = null;
            if (recipeModal.isEditMode && recipeModal.editRecipeData) {
                const url = `${window.location.origin}/api/recipe/${recipeModal.editRecipeData.id}`;
                await axios.patch(url, data);
                toast.success(t('recipe_updated'));
            } else {
                const url = `${window.location.origin}/api/recipes`;
                const response = await axios.post(url, data);
                createdRecipeId = response?.data?.id || null;
                const hasDraftToDelete = Boolean(
                    getValues('draftId') || data.draftId || draftData?.draftId
                );
                if (!isRemixSubmission || hasDraftToDelete) {
                    await deleteDraft();
                }
                toast.success(t('recipe_posted'));
            }

            reset({
                categories: [],
                mealTypes: [],
                method: '',
                imageSrc: '',
                imageSrc1: '',
                imageSrc2: '',
                imageSrc3: '',
                title: '',
                description: '',
                ingredients: [],
                steps: [],
                minutes: 30,
                prepTime: undefined,
                cookTime: undefined,
                coCooksIds: [],
                linkedRecipeIds: [],
                youtubeUrl: '',
                questId: '',
                draftId: '',
                inviteToken: '',
                forkedFromRecipeId: '',
            });
            setStep(STEPS.CATEGORY);

            const isCreatePage =
                typeof window !== 'undefined' &&
                window.location.pathname.startsWith('/recipes/create');

            if ((isRemixSubmission || isCreatePage) && createdRecipeId) {
                recipeModal.onClose?.({ skipCallback: true });
                if (push) {
                    push(`/recipes/${createdRecipeId}`);
                }
            } else {
                recipeModal.onClose?.();
                if (refresh) {
                    refresh();
                }
            }
        } catch (error: any) {
            toast.error(
                error?.response?.data?.error || t('something_went_wrong')
            );
        } finally {
            setIsLoading(false);
        }
    };

    const actionLabel = useMemo(() => {
        if (step === STEPS.IMAGES) {
            if (isLoading) {
                return recipeModal.isEditMode
                    ? t('updating_recipe') || 'Updating...'
                    : t('creating_recipe') || 'Creating...';
            }
            return recipeModal.isEditMode ? t('update') : t('create');
        }
        return t('next');
    }, [step, t, recipeModal.isEditMode, isLoading]);

    const secondaryActionLabel = useMemo(() => {
        if (step === STEPS.CATEGORY) {
            return undefined;
        }
        return t('back');
    }, [step, t]);

    return {
        isLoading,
        onBack,
        onNext,
        onSubmit,
        actionLabel,
        secondaryActionLabel,
    };
}
