'use client';

import { useTranslation } from 'react-i18next';
import { useMemo } from 'react';
import Heading from '@/app/components/navigation/Heading';
import CategoryInput from '@/app/components/inputs/CategoryInput';
import { categories } from '@/app/components/navbar/categoriesData';
import { MEAL_TYPES, RECIPE_MAX_CATEGORIES } from '@/app/utils/constants';
import { toast } from 'react-hot-toast';

interface CategoryStepProps {
    selectedCategories: string[];
    onCategorySelect: (categories: string[]) => void;
    selectedMealTypes?: string[];
    onMealTypesChange?: (mealTypes: string[]) => void;
}

const EMPTY_CATEGORIES: string[] = [];
const EMPTY_MEAL_TYPES: string[] = [];

const CategoryStep: React.FC<CategoryStepProps> = ({
    selectedCategories = EMPTY_CATEGORIES,
    onCategorySelect,
    selectedMealTypes = EMPTY_MEAL_TYPES,
    onMealTypesChange,
}) => {
    const { t } = useTranslation();

    const selectedCategoriesSet = useMemo(
        () => new Set(selectedCategories),
        [selectedCategories]
    );

    const handleCategoryClick = (categoryLabel: string) => {
        const isSelected = selectedCategories.includes(categoryLabel);

        if (isSelected) {
            // Remove category if already selected
            onCategorySelect(
                selectedCategories.filter((cat) => cat !== categoryLabel)
            );
        } else {
            // Add category if not selected and under limit
            if (selectedCategories.length >= RECIPE_MAX_CATEGORIES) {
                toast.error(
                    t('max_categories_reached') ||
                        `Maximum of ${RECIPE_MAX_CATEGORIES} categories allowed`
                );
                return;
            }
            onCategorySelect([...selectedCategories, categoryLabel]);
        }
    };

    const safeMealTypes = Array.isArray(selectedMealTypes)
        ? selectedMealTypes
        : EMPTY_MEAL_TYPES;

    const handleMealTypeToggle = (mealType: string) => {
        if (!onMealTypesChange) return;
        const isSelected = safeMealTypes.includes(mealType);
        if (isSelected) {
            onMealTypesChange(safeMealTypes.filter((mt) => mt !== mealType));
        } else {
            onMealTypesChange([...safeMealTypes, mealType]);
        }
    };

    return (
        <div className="flex flex-col gap-6">
            <Heading
                title={t('title_category_recipe')}
                subtitle={`${(t('subtitle_categories_recipe') || '').trim()} (${selectedCategories.length}/${RECIPE_MAX_CATEGORIES})`}
            />
            <div className="grid max-h-[45vh] grid-cols-2 gap-3 overflow-y-auto">
                {categories.reduce((acc: React.ReactNode[], item) => {
                    if (item.label.toLowerCase() !== 'award-winning') {
                        acc.push(
                            <div
                                key={item.label}
                                className="col-span-1"
                            >
                                <CategoryInput
                                    onClick={handleCategoryClick}
                                    selected={selectedCategoriesSet.has(
                                        item.label
                                    )}
                                    label={item.label}
                                    icon={item.icon}
                                    dataCy={`category-box-${item.label}`}
                                />
                            </div>
                        );
                    }
                    return acc;
                }, [])}
            </div>
            {onMealTypesChange && (
                <div className="flex flex-col gap-2 border-t border-neutral-200/80 pt-4 dark:border-neutral-800">
                    <div className="flex flex-col gap-0.5">
                        <span className="text-sm font-semibold text-neutral-800 dark:text-neutral-200">
                            {String(
                                t('meal_types_optional', {
                                    defaultValue: 'Meal type (optional)',
                                }) || 'Meal type (optional)'
                            )}
                        </span>
                        <span className="text-xs text-neutral-500 dark:text-neutral-400">
                            {String(
                                t('meal_types_hint', {
                                    defaultValue:
                                        'Leave empty for sauces or to let Tagatoni classify it automatically',
                                }) ||
                                    'Leave empty for sauces or to let Tagatoni classify it automatically'
                            )}
                        </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {MEAL_TYPES.map((mealType) => {
                            const isSelected = safeMealTypes.includes(mealType);
                            const label = String(
                                t(mealType, { defaultValue: mealType }) ||
                                    mealType
                            );

                            return (
                                <button
                                    key={mealType}
                                    type="button"
                                    aria-pressed={isSelected}
                                    onClick={() =>
                                        handleMealTypeToggle(mealType)
                                    }
                                    data-testid={`meal-type-option-${mealType}`}
                                    className={`cursor-pointer rounded-full border px-3 py-1.5 text-xs font-medium capitalize transition ${
                                        isSelected
                                            ? 'border-green-450/50 bg-green-450 font-semibold text-neutral-900 shadow-2xs'
                                            : 'border-neutral-200/80 bg-neutral-50/80 text-neutral-600 hover:border-neutral-300 hover:bg-neutral-100 dark:border-neutral-700/60 dark:bg-neutral-800/60 dark:text-neutral-300 dark:hover:border-neutral-600 dark:hover:bg-neutral-800'
                                    }`}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
};

export default CategoryStep;
