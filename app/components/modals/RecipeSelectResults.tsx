'use client';

import React from 'react';
import CustomProxyImage from '@/app/components/optimization/CustomProxyImage';

interface RecipeSelectResultsProps {
    results: any[];
    isLoading: boolean;
    canShowNoResults: boolean;
    activeMealType?: string | null;
    onClearMealType?: () => void;
    onSelectRecipe: (recipe: any) => void;
    t: any;
}

const translateOrFallback = (t: any, key: string, fallback: string): string => {
    const value = t?.(key, { defaultValue: fallback });
    if (!value || value === key) {
        return fallback;
    }
    return String(value);
};

export const RecipeSelectResults: React.FC<RecipeSelectResultsProps> = ({
    results,
    isLoading,
    canShowNoResults,
    activeMealType,
    onClearMealType,
    onSelectRecipe,
    t,
}) => {
    if (isLoading) {
        return (
            <div className="max-h-[300px] overflow-y-auto pr-1">
                <div className="py-6 text-center text-sm font-light text-neutral-400">
                    {t('loading') || 'Loading...'}
                </div>
            </div>
        );
    }

    if (results.length > 0) {
        return (
            <div className="max-h-[300px] overflow-y-auto pr-1">
                <div className="flex flex-col gap-2">
                    {results.map((recipe) => (
                        <button
                            key={recipe.id}
                            type="button"
                            onClick={() => onSelectRecipe(recipe)}
                            data-cy="recipe-select-option"
                            className="flex w-full cursor-pointer flex-row items-center gap-3 rounded-xl p-2 text-left transition-colors duration-200 hover:bg-neutral-100 focus:outline-hidden dark:hover:bg-neutral-800"
                        >
                            {recipe.imageSrc && (
                                <CustomProxyImage
                                    src={recipe.imageSrc}
                                    alt={recipe.title}
                                    width={48}
                                    height={48}
                                    className="size-12 shrink-0 rounded-lg object-cover"
                                />
                            )}
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-sm font-semibold">
                                    {recipe.title}
                                </span>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-light text-neutral-400">
                                    {recipe.user && (
                                        <span>
                                            by {recipe.user.name || 'Anonymous'}
                                        </span>
                                    )}
                                    {typeof recipe.calories === 'number' && (
                                        <span className="font-medium text-neutral-500 dark:text-neutral-300">
                                            {recipe.calories} kcal
                                        </span>
                                    )}
                                    {typeof recipe.protein === 'number' && (
                                        <span
                                            data-testid="recipe-result-protein"
                                            className="dark:text-green-450 font-medium text-neutral-600"
                                        >
                                            {recipe.protein}g{' '}
                                            {String(
                                                t?.('macro_short_protein', {
                                                    defaultValue: 'P',
                                                }) === 'macro_short_protein'
                                                    ? 'P'
                                                    : t?.(
                                                          'macro_short_protein',
                                                          {
                                                              defaultValue: 'P',
                                                          }
                                                      ) || 'P'
                                            )}
                                        </span>
                                    )}
                                    {typeof recipe.carbohydrates ===
                                        'number' && (
                                        <span className="text-neutral-500 dark:text-neutral-400">
                                            {recipe.carbohydrates}g{' '}
                                            {String(
                                                t?.(
                                                    'macro_short_carbohydrates',
                                                    {
                                                        defaultValue: 'C',
                                                    }
                                                ) ===
                                                    'macro_short_carbohydrates'
                                                    ? 'C'
                                                    : t?.(
                                                          'macro_short_carbohydrates',
                                                          {
                                                              defaultValue: 'C',
                                                          }
                                                      ) || 'C'
                                            )}
                                        </span>
                                    )}
                                    {typeof recipe.fat === 'number' && (
                                        <span className="text-neutral-500 dark:text-neutral-400">
                                            {recipe.fat}g{' '}
                                            {String(
                                                t?.('macro_short_fat', {
                                                    defaultValue: 'F',
                                                }) === 'macro_short_fat'
                                                    ? 'F'
                                                    : t?.('macro_short_fat', {
                                                          defaultValue: 'F',
                                                      }) || 'F'
                                            )}
                                        </span>
                                    )}
                                </div>
                            </div>
                        </button>
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div className="max-h-[300px] overflow-y-auto pr-1">
            {canShowNoResults ? (
                <div className="flex flex-col items-center gap-2.5 py-6 text-center">
                    <div className="text-neutral-450 text-sm font-light">
                        {t('no_recipes_found')}
                    </div>
                    {activeMealType && onClearMealType && (
                        <>
                            <p className="text-xs text-neutral-500 dark:text-neutral-400">
                                {translateOrFallback(
                                    t,
                                    'no_meal_type_recipes_hint',
                                    'No recipes match this meal slot and filters yet.'
                                )}
                            </p>
                            <button
                                type="button"
                                onClick={onClearMealType}
                                data-testid="include-all-meal-types-button"
                                className="border-green-450/50 bg-green-450/15 hover:bg-green-450/30 dark:border-green-450/40 dark:bg-green-450/15 dark:hover:bg-green-450/25 inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold text-neutral-900 transition dark:text-neutral-100"
                            >
                                {translateOrFallback(
                                    t,
                                    'include_all_meal_types',
                                    'Include all meal types'
                                )}
                            </button>
                        </>
                    )}
                </div>
            ) : (
                <div className="text-neutral-450 py-8 text-center text-sm font-light dark:text-neutral-500">
                    {t('type_to_search') ||
                        'Type at least 2 characters to search'}
                </div>
            )}
        </div>
    );
};
