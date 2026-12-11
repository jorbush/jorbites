'use client';

import { useState, useMemo, useCallback } from 'react';
import { useForm, FieldValues } from 'react-hook-form';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';
import type { SafeUser, RecipeModalStateLike, DraftData } from '@/app/types';
import { STEPS, STEPS_LENGTH } from '@/app/utils/constants';
import { useDraftSync } from '@/app/hooks/useDraftSync';
import { useDraftPersistence } from '@/app/hooks/useDraftPersistence';
import { buildInitialRecipeDefaultValues } from './recipeFormDefaults';
import { useRecipeRelatedContent } from './useRecipeRelatedContent';
import { useRecipeItemsState } from './useRecipeItemsState';
import { useRecipeStepNavigation } from './useRecipeStepNavigation';
import { useRecipeFormLock } from './useRecipeFormLock';
import { useDraftSwitchSync } from './useDraftSwitchSync';

export type { RecipeModalStateLike };

interface UseRecipeFormStateProps {
    recipeModal: RecipeModalStateLike;
    currentUser?: SafeUser | null;
    draftData?: Partial<DraftData> | null;
    mutateDraft?: () => Promise<unknown>;
}

export function useRecipeFormState({
    recipeModal,
    currentUser,
    draftData: propDraftData,
    mutateDraft: propMutateDraft,
}: UseRecipeFormStateProps) {
    const { refresh } = useRouter() || {};
    const { t } = useTranslation();
    const isForkMode = Boolean(recipeModal.forkRecipeData);

    const { draftData, isLoadingDraft, mutateDraft, syncFormFromDraft } =
        useDraftSync({
            activeDraftId: recipeModal.activeDraftId,
            isEditMode: Boolean(recipeModal.isEditMode),
            skipDefaultDraftFetch: isForkMode && !recipeModal.activeDraftId,
            currentUser,
            isOpen: Boolean(recipeModal.isOpen),
            initialDraftData: propDraftData,
            initialMutateDraft: propMutateDraft,
        });

    const [step, setStep] = useState(() => {
        if (
            !recipeModal.isEditMode &&
            !isForkMode &&
            draftData &&
            draftData.currentStep !== undefined
        ) {
            return Math.max(
                0,
                Math.min(draftData.currentStep, STEPS_LENGTH - 1)
            );
        }
        return STEPS.CATEGORY;
    });

    const initialDefaultValues = useMemo(
        () => buildInitialRecipeDefaultValues(recipeModal, draftData, t),
        [recipeModal, draftData, t]
    );

    const {
        register,
        handleSubmit,
        setValue,
        watch,
        getValues,
        reset,
        formState: { errors, isDirty },
    } = useForm<FieldValues>({
        defaultValues: initialDefaultValues,
    });

    const categories = watch('categories');
    const mealTypes = watch('mealTypes');
    const minutes = watch('minutes');
    const prepTime = watch('prepTime');
    const cookTime = watch('cookTime');
    const imageSrc = watch('imageSrc');
    const method = watch('method');
    const rawCoCooksIds = watch('coCooksIds');
    const rawLinkedRecipeIds = watch('linkedRecipeIds');
    const questId = watch('questId');

    const coCooksIds: string[] = useMemo(
        () => (Array.isArray(rawCoCooksIds) ? rawCoCooksIds : []),
        [rawCoCooksIds]
    );

    const linkedRecipeIds: string[] = useMemo(
        () => (Array.isArray(rawLinkedRecipeIds) ? rawLinkedRecipeIds : []),
        [rawLinkedRecipeIds]
    );

    const updateFormField = useCallback(
        (id: string, value: unknown) => {
            setValue(id, value, {
                shouldDirty: true,
                shouldTouch: true,
                shouldValidate: true,
            });
        },
        [setValue]
    );

    const setCustomValue = updateFormField;

    const {
        numIngredients,
        numSteps,
        setNumIngredients,
        setNumSteps,
        ingredientsInputMode,
        setIngredientsInputMode,
        stepsInputMode,
        setStepsInputMode,
        addIngredientInput,
        removeIngredientInput,
        setIngredients,
        addStepInput,
        removeStepInput,
        setSteps,
    } = useRecipeItemsState({
        recipeModal,
        draftData,
        updateFormField,
        t,
    });

    const formAccessor = useMemo(
        () => ({
            watch,
            getValues,
            setValue,
        }),
        [watch, getValues, setValue]
    );

    const isViewer = Boolean(
        (draftData?.type === 'shared' || Boolean(draftData?.ownerId)) &&
        currentUser?.id &&
        draftData?.ownerId !== currentUser.id &&
        draftData?.coCookRoles?.[currentUser.id] === 'viewer'
    );

    const { lock, isCurrentStepLocked } = useRecipeFormLock({
        recipeModal,
        draftData,
        coCooksIds,
        watch,
        step,
        currentUser,
        isViewer,
    });

    syncFormFromDraft(setValue, getValues, step, lock);

    const forkBaseline = useMemo(() => {
        const sourceId =
            recipeModal.forkedFromRecipeId || draftData?.forkedFromRecipeId;
        if (!sourceId) return null;
        return {
            forkedFromRecipeId: sourceId,
            forkedFromTitle:
                recipeModal.forkRecipeData?.title ??
                draftData?.forkedFromTitle ??
                undefined,
            forkedFromIngredients:
                recipeModal.forkRecipeData?.ingredients ??
                draftData?.forkedFromIngredients,
            forkedFromSteps:
                recipeModal.forkRecipeData?.steps ?? draftData?.forkedFromSteps,
        };
    }, [recipeModal.forkedFromRecipeId, recipeModal.forkRecipeData, draftData]);

    const {
        saveDraft: _saveDraft,
        copyInviteLink: _copyInviteLink,
        deleteDraft: _deleteDraft,
        isSaving,
        flushDraftSaves,
        isInSessionCreatedDraft,
    } = useDraftPersistence({
        recipeModal,
        mutateDraft,
        forkBaseline,
    });

    useDraftSwitchSync({
        isEditMode: Boolean(recipeModal.isEditMode),
        draftData,
        isInSessionCreatedDraft,
        setStep,
        setNumIngredients,
        setNumSteps,
    });

    const {
        selectedCoCooks,
        selectedLinkedRecipes,
        selectedQuest,
        addCoCook,
        removeCoCook,
        addLinkedRecipe,
        removeLinkedRecipe,
        selectQuest,
        removeQuest,
    } = useRecipeRelatedContent({
        recipeModal,
        draftData,
        coCooksIds,
        linkedRecipeIds,
        questId,
        updateFormField,
        t,
    });

    const copyInviteLink = async () => {
        await _copyInviteLink(
            formAccessor,
            step,
            draftData,
            numIngredients,
            numSteps,
            ingredientsInputMode,
            stepsInputMode
        );
    };

    const saveDraft = async (
        stepOverride?: number | React.MouseEvent
    ): Promise<boolean> => {
        if (isViewer) {
            return false;
        }
        return _saveDraft(
            formAccessor,
            step,
            draftData,
            numIngredients,
            numSteps,
            ingredientsInputMode,
            stepsInputMode,
            stepOverride
        );
    };

    const deleteDraft = async () => {
        await _deleteDraft(formAccessor, draftData);
    };

    const {
        isLoading,
        onBack,
        onNext,
        onSubmit,
        actionLabel,
        secondaryActionLabel,
    } = useRecipeStepNavigation({
        step,
        setStep,
        recipeModal,
        draftData,
        isDirty,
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
        isViewer,
        t,
        refresh,
    });

    return {
        step,
        setStep,
        numIngredients,
        numSteps,
        isLoading,
        isSaving,
        isDirty,
        selectedCoCooks,
        selectedLinkedRecipes,
        selectedQuest,
        ingredientsInputMode,
        setIngredientsInputMode,
        stepsInputMode,
        setStepsInputMode,
        register,
        handleSubmit,
        setValue,
        watch,
        getValues,
        errors,
        reset,
        categories,
        mealTypes,
        minutes,
        prepTime,
        cookTime,
        imageSrc,
        method,
        addCoCook,
        removeCoCook,
        addLinkedRecipe,
        removeLinkedRecipe,
        selectQuest,
        removeQuest,
        saveDraft,
        flushDraftSaves,
        copyInviteLink,
        lock,
        isCurrentStepLocked,
        addIngredientInput,
        removeIngredientInput,
        setIngredients,
        addStepInput,
        removeStepInput,
        setSteps,
        actionLabel,
        secondaryActionLabel,
        onNext,
        onBack,
        onSubmit,
        setCustomValue,
        draftData,
        isLoadingDraft,
        mutateDraft,
        isViewer,
        isInSessionCreatedDraft,
    };
}
